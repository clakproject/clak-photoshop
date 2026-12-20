// What a script changed: the document's size and mode, layers added, removed, renamed, moved,
// shown or hidden, and documents opened or closed. Reported after execute_script, so the agent
// does not need to print it.

const {app} = require("photoshop");

const {safe, round} = require("./summary.js");

// Each layer costs a few reads before and after every script: about a second per 300 layers.
const MAX_LAYERS = 1000;
const MAX_PER_GROUP = 20;

// Where a layer is, compactly: "left,top width×height", in pixels.
function place(bounds) {
    if (!bounds) {
        return null;
    }
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    return width > 0 && height > 0 ? `${round(bounds.left)},${round(bounds.top)} ${round(width)}×${round(height)}` : "empty";
}

function layerState(layer, parentId, layers) {
    if (layers.size >= MAX_LAYERS) {
        return;
    }
    const kind = safe(() => String(layer.kind), "layer");
    layers.set(layer.id, {
        name: safe(() => layer.name, "?"),
        kind,
        visible: safe(() => layer.visible, true),
        opacity: round(safe(() => layer.opacity, 100)),
        bounds: kind === "group" ? null : place(safe(() => layer.bounds, null)),
        parent: parentId,
    });
    if (kind === "group") {
        for (const child of safe(() => layer.layers, [])) {
            layerState(child, layer.id, layers);
        }
    }
}

function snapshot(doc) {
    const documents = new Map();
    for (const other of safe(() => Array.from(app.documents), [])) {
        documents.set(other.id, safe(() => other.name, "?"));
    }
    if (!doc) {
        return {documents, doc: null};
    }
    const layers = new Map();
    for (const layer of safe(() => doc.layers, [])) {
        layerState(layer, null, layers);
    }
    return {
        documents,
        doc: {
            id: doc.id,
            name: safe(() => doc.name, "?"),
            size: `${safe(() => doc.width, 0)}×${safe(() => doc.height, 0)} px`,
            resolution: round(safe(() => doc.resolution, 72), 2),
            mode: safe(() => String(doc.mode), "?"),
            bits: safe(() => String(doc.bitsPerChannel), "?"),
            layers,
            truncated: layers.size >= MAX_LAYERS,
        },
    };
}

function group(title, items, out) {
    if (!items.length) {
        return;
    }
    const shown = items.slice(0, MAX_PER_GROUP);
    const more = items.length > shown.length ? ` … and ${items.length - shown.length} more` : "";
    out.push(`${title}: ${shown.join("; ")}${more}`);
}

function label(id, state) {
    return `"${state.name}" [${id}]`;
}

function diff(before, after) {
    const out = [];
    const opened = [];
    const closed = [];
    for (const [id, name] of after.documents) {
        if (!before.documents.has(id)) {
            opened.push(`${name} (id ${id})`);
        }
    }
    for (const [id, name] of before.documents) {
        if (!after.documents.has(id)) {
            closed.push(`${name} (id ${id})`);
        }
    }
    group("Documents opened or created", opened, out);
    group("Documents closed", closed, out);

    const a = before.doc;
    const b = after.doc;
    if (!a) {
        return out;
    }
    if (!b) {
        out.push("This document was closed.");
        return out;
    }
    const docChanges = [];
    if (a.name !== b.name) {
        docChanges.push(`name ${a.name} → ${b.name}`);
    }
    if (a.size !== b.size) {
        docChanges.push(`size ${a.size} → ${b.size}`);
    }
    if (a.resolution !== b.resolution) {
        docChanges.push(`resolution ${a.resolution} → ${b.resolution} ppi`);
    }
    if (a.mode !== b.mode) {
        docChanges.push(`mode ${a.mode} → ${b.mode}`);
    }
    if (a.bits !== b.bits) {
        docChanges.push(`depth ${a.bits} → ${b.bits}`);
    }
    group("Document", docChanges, out);

    const added = [];
    const removed = [];
    const renamed = [];
    const moved = [];
    const shown = [];
    const hidden = [];
    const opacity = [];
    const regrouped = [];
    for (const [id, state] of b.layers) {
        const old = a.layers.get(id);
        if (!old) {
            added.push(`${label(id, state)} ${state.kind}${state.bounds ? " at " + state.bounds : ""}`);
            continue;
        }
        if (old.name !== state.name) {
            renamed.push(`"${old.name}" → "${state.name}" [${id}]`);
        }
        if (old.bounds !== state.bounds) {
            moved.push(`${label(id, state)} from ${old.bounds} to ${state.bounds}`);
        }
        if (old.visible !== state.visible) {
            (state.visible ? shown : hidden).push(label(id, state));
        }
        if (old.opacity !== state.opacity) {
            opacity.push(`${label(id, state)} ${old.opacity}% → ${state.opacity}%`);
        }
        if (old.parent !== state.parent) {
            const parent = state.parent === null ? "top level" : `group [${state.parent}]`;
            regrouped.push(`${label(id, state)} → ${parent}`);
        }
    }
    if (!b.truncated) {
        for (const [id, state] of a.layers) {
            if (!b.layers.has(id)) {
                removed.push(label(id, state));
            }
        }
    }
    group("Layers added", added, out);
    group("Layers removed", removed, out);
    group("Layers renamed", renamed, out);
    group("Layers moved or resized", moved, out);
    group("Layers shown", shown, out);
    group("Layers hidden", hidden, out);
    group("Opacity", opacity, out);
    group("Layers moved to another group", regrouped, out);
    return out;
}

module.exports = {snapshot, diff};
