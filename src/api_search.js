// search_api: what this Photoshop's JavaScript API really has, found by introspection, so an agent
// checks a name before using it. The DOM changes between versions, and its code is minified: the
// members, their kind, the number of arguments and the enum values are what can be read.

const photoshop = require("photoshop");

const {safe} = require("./summary.js");

const {app, core, action, imaging, constants} = photoshop;

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
// Named as scripts name them; the DOM's objects go by their typename (Document, Layer...).
const MODULES = ["photoshop", "app", "core", "action", "imaging"];

function allLayers(layers, out = []) {
    for (const layer of layers) {
        out.push(layer);
        const children = safe(() => layer.layers, null);
        if (children) {
            allLayers(children, out);
        }
    }
    return out;
}

// Objects to read the members of: [label, how to reach them, the instance].
function roots(doc) {
    const layers = doc ? safe(() => allLayers(doc.layers), []) : [];
    const textLayer = layers.find((layer) => safe(() => String(layer.kind), "") === "text");
    const textItem = textLayer ? safe(() => textLayer.textItem, null) : null;
    const list = [
        ["photoshop", "require(\"photoshop\")", photoshop],
        ["app", "app", app],
        ["core", "core", core],
        ["action", "action", action],
        ["imaging", "imaging", imaging],
        ["SolidColor", "app.foregroundColor", safe(() => app.foregroundColor, null)],
        ["RGBColor", "app.foregroundColor.rgb", safe(() => app.foregroundColor.rgb, null)],
        ["Preferences", "app.preferences", safe(() => app.preferences, null)],
    ];
    const preferences = safe(() => app.preferences, null);
    if (preferences) {
        for (const name of memberNames(preferences)) {
            const value = safe(() => preferences[name], null);
            if (value && typeof value === "object") {
                list.push([null, `app.preferences.${name}`, value]);
            }
        }
    }
    if (doc) {
        list.push(
            ["Document", "doc", doc],
            ["Layers", "doc.layers", safe(() => doc.layers, null)],
            ["Layer", "a layer", layers[0] || null],
            ["TextItem", "layer.textItem", textItem],
            ["CharacterStyle", "layer.textItem.characterStyle", textItem ? safe(() => textItem.characterStyle, null) : null],
            ["ParagraphStyle", "layer.textItem.paragraphStyle", textItem ? safe(() => textItem.paragraphStyle, null) : null],
            ["Selection", "doc.selection", safe(() => doc.selection, null)],
            ["Channels", "doc.channels", safe(() => doc.channels, null)],
            ["Channel", "doc.channels[0]", safe(() => doc.channels[0], null)],
            ["Guides", "doc.guides", safe(() => doc.guides, null)],
            ["HistoryStates", "doc.historyStates", safe(() => doc.historyStates, null)],
            ["HistoryState", "doc.activeHistoryState", safe(() => doc.activeHistoryState, null)],
            ["LayerComps", "doc.layerComps", safe(() => doc.layerComps, null)],
            ["ColorSamplers", "doc.colorSamplers", safe(() => doc.colorSamplers, null)],
            ["CountItems", "doc.countItems", safe(() => doc.countItems, null)],
            ["PathItems", "doc.pathItems", safe(() => doc.pathItems, null)],
            ["SaveMethods", "doc.saveAs", safe(() => doc.saveAs, null)],
        );
    }
    return list.filter(([, , object]) => object && (typeof object === "object" || typeof object === "function"));
}

function memberNames(object) {
    const names = new Set();
    let current = object;
    while (current && current !== Object.prototype && current !== Function.prototype) {
        for (const name of Object.getOwnPropertyNames(current)) {
            if (name !== "constructor" && !name.startsWith("_")) {
                names.add(name);
            }
        }
        current = Object.getPrototypeOf(current);
    }
    return Array.from(names);
}

function descriptor(object, name) {
    let current = object;
    while (current) {
        const found = Object.getOwnPropertyDescriptor(current, name);
        if (found) {
            return found;
        }
        current = Object.getPrototypeOf(current);
    }
    return null;
}

let cache = null;

function build(doc) {
    const entries = [];
    const seen = new Set();
    for (const [label, path, object] of roots(doc)) {
        const typename = safe(() => (typeof object.typename === "string" ? object.typename : null), null);
        const owner = MODULES.includes(label) ? label : (typename || label || path);
        if (seen.has(owner)) {
            continue;
        }
        seen.add(owner);
        for (const name of memberNames(object)) {
            const found = descriptor(object, name);
            if (!found) {
                continue;
            }
            let kind;
            if (typeof found.value === "function") {
                const source = safe(() => Function.prototype.toString.call(found.value), "");
                const isClass = /^class\b/.test(source);
                const isAsync = /^async\b/.test(source);
                kind = isClass ? "class" : `${isAsync ? "async " : ""}method, ${found.value.length} argument${found.value.length === 1 ? "" : "s"}`;
            } else if (found.get || found.set) {
                kind = found.set ? "property" : "read-only property";
            } else {
                kind = "value";
            }
            entries.push({name: `${owner}.${name}`, kind, object, member: name, path});
        }
    }
    for (const name of Object.getOwnPropertyNames(constants)) {
        const values = safe(() => constants[name], null);
        if (!values || typeof values !== "object") {
            continue;
        }
        for (const key of Object.keys(values)) {
            entries.push({name: `constants.${name}.${key}`, kind: `= ${JSON.stringify(values[key])}`});
        }
    }
    return entries;
}

function preview(entry) {
    if (!entry.object || entry.kind === "class" || /method/.test(entry.kind)) {
        return "";
    }
    const value = safe(() => entry.object[entry.member], undefined);
    if (value === undefined) {
        return "";
    }
    if (value === null) {
        return " (now null)";
    }
    if (typeof value === "object") {
        if (typeof value.typename === "string") {
            return ` → ${value.typename}`;
        }
        const text = safe(() => JSON.stringify(value), "");
        return text ? ` (now ${text.length > 80 ? text.slice(0, 79) + "…" : text})` : "";
    }
    const text = typeof value === "string" ? JSON.stringify(value) : String(value);
    return ` : ${typeof value} (now ${text.length > 60 ? text.slice(0, 59) + "…" : text})`;
}

function search(doc, query, limit) {
    const words = String(query).toLowerCase().split(/[\s.]+/).filter(Boolean);
    if (!words.length) {
        return "Give some words to search for, for example \"Layer translate\" or \"constants BlendMode\".";
    }
    const count = Math.min(Math.max(Math.round(limit), 1), MAX_LIMIT);
    // Rebuilt when the document changes: the members found depend on what the document has.
    const key = doc ? doc.id : null;
    if (!cache || cache.key !== key) {
        cache = {key, entries: build(doc)};
    }
    const matches = cache.entries.filter((entry) => {
        const name = entry.name.toLowerCase();
        return words.every((word) => name.includes(word));
    });
    if (!matches.length) {
        return `Nothing matches "${query}" in this Photoshop's DOM. What the DOM lacks is done with batchPlay: ` +
            "read a descriptor with {_obj: \"get\", _target: [{_ref: \"layer\", _id: id}]}, or ask the user to do it " +
            "once with the Actions panel recording.";
    }
    const lines = matches.slice(0, count).map((entry) => `${entry.name} — ${entry.kind}${preview(entry)}`);
    if (matches.length > count) {
        lines.push(`… ${matches.length - count} more: add words, or raise limit.`);
    }
    return lines.join("\n");
}

module.exports = {search, DEFAULT_LIMIT};
