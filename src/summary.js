// get_document_summary: what the agent needs to know about the document before working on it.

const {app} = require("photoshop");

const MAX_LAYERS = 200;
const MAX_TEXT = 80;

function safe(read, fallback) {
    try {
        const value = read();
        return value === undefined ? fallback : value;
    } catch (error) {
        return fallback;
    }
}

function round(value, digits = 0) {
    const factor = 10 ** digits;
    return Math.round(Number(value) * factor) / factor;
}

function documentById(id) {
    for (const doc of app.documents) {
        if (doc.id === id) {
            return doc;
        }
    }
    return null;
}

function boundsText(bounds) {
    if (!bounds) {
        return null;
    }
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    if (width <= 0 || height <= 0) {
        return "empty";
    }
    return `${round(bounds.left)},${round(bounds.top)} → ${round(bounds.right)},${round(bounds.bottom)} ` +
        `(${round(width)}×${round(height)})`;
}

function clip(text, limit) {
    const flat = String(text).replace(/\s+/g, " ").trim();
    return flat.length > limit ? flat.slice(0, limit - 1) + "…" : flat;
}

// Short names for the enum values the DOM returns.
const MODES = {
    RGBColorMode: "RGB", CMYKColorMode: "CMYK", labColorMode: "Lab", grayscaleMode: "Grayscale",
    bitmapMode: "Bitmap", indexedColorMode: "Indexed", duotoneMode: "Duotone", multichannelMode: "Multichannel",
};
const BITS = {bitDepth1: "1 bit", bitDepth8: "8 bit", bitDepth16: "16 bit", bitDepth32: "32 bit"};

function layerLine(layer, depth) {
    const kind = safe(() => String(layer.kind), "layer");
    const parts = [`${"  ".repeat(depth)}- [${layer.id}] ${safe(() => layer.name, "?")} — ${kind}`];
    if (kind === "text") {
        const contents = safe(() => layer.textItem.contents, null);
        if (contents !== null) {
            parts.push(`"${clip(contents, MAX_TEXT)}"`);
        }
    }
    if (kind !== "group") {
        const bounds = boundsText(safe(() => layer.bounds, null));
        if (bounds) {
            parts.push(bounds);
        }
    }
    const notes = [];
    if (!safe(() => layer.visible, true)) {
        notes.push("hidden");
    }
    const opacity = safe(() => layer.opacity, 100);
    if (round(opacity) !== 100) {
        notes.push(`opacity ${round(opacity)}%`);
    }
    const fill = safe(() => layer.fillOpacity, 100);
    if (round(fill) !== 100) {
        notes.push(`fill ${round(fill)}%`);
    }
    const blend = safe(() => String(layer.blendMode), "normal");
    if (blend !== "normal" && blend !== "passThrough") {
        notes.push(`blend ${blend}`);
    }
    if (safe(() => layer.isClippingMask, false)) {
        notes.push("clipped");
    }
    if (safe(() => layer.isBackgroundLayer, false)) {
        notes.push("background");
    } else if (safe(() => layer.allLocked, false)) {
        notes.push("locked");
    }
    if (notes.length) {
        parts.push(notes.join(", "));
    }
    return parts.join(", ");
}

function walk(layers, depth, out, counts) {
    for (const layer of layers) {
        counts.total += 1;
        const kind = safe(() => String(layer.kind), "layer");
        counts.kinds[kind] = (counts.kinds[kind] || 0) + 1;
        if (out.length < MAX_LAYERS) {
            out.push(layerLine(layer, depth));
        }
        if (kind === "group") {
            walk(safe(() => layer.layers, []), depth + 1, out, counts);
        }
    }
}

function build(doc) {
    const lines = [];
    const path = safe(() => doc.path, "");
    const saved = safe(() => doc.saved, true);
    lines.push(`Document: ${doc.name} (id ${doc.id})` +
        (path ? `, ${path}` : ", never saved") + (saved ? "" : ", unsaved changes"));

    const width = safe(() => doc.width, 0);
    const height = safe(() => doc.height, 0);
    const resolution = safe(() => doc.resolution, 72);
    const centimetres = (pixels) => round(pixels / resolution * 2.54, 2);
    const mode = safe(() => String(doc.mode), "?");
    const bits = safe(() => String(doc.bitsPerChannel), "");
    const profile = safe(() => doc.colorProfileName, "");
    const profileText = profile && profile !== "None" ? `, profile "${profile}"` : ", no color profile";
    lines.push(`Size: ${width}×${height} px at ${round(resolution, 2)} ppi ` +
        `(${centimetres(width)}×${centimetres(height)} cm); ${MODES[mode] || mode}` +
        (bits ? ` ${BITS[bits] || bits}` : "") + profileText);

    const active = safe(() => Array.from(doc.activeLayers).map((layer) => `"${layer.name}" [${layer.id}]`), []);
    lines.push(`Active layers: ${active.length ? active.join(", ") : "none"}`);

    const selection = safe(() => doc.selection.bounds, null);
    lines.push(`Selection: ${selection ? boundsText(selection) : "none"}`);

    const guides = safe(() => doc.guides.length, 0);
    const history = safe(() => doc.historyStates.length, 0);
    const state = safe(() => doc.activeHistoryState.name, "");
    lines.push(`Guides: ${guides}; history: ${history} states` + (state ? `, current "${state}"` : ""));

    const out = [];
    const counts = {total: 0, kinds: {}};
    walk(safe(() => doc.layers, []), 0, out, counts);
    const kinds = Object.entries(counts.kinds).map(([kind, count]) => `${count} ${kind}`).join(", ");
    lines.push(`Layers: ${counts.total}` + (kinds ? ` (${kinds})` : "") +
        ". Top to bottom: [id] name — kind, text, bounds left,top → right,bottom (width×height) in px, notes:");
    lines.push(...out);
    if (counts.total > out.length) {
        lines.push(`… ${counts.total - out.length} more layers not listed.`);
    }

    const others = safe(() => Array.from(app.documents).filter((other) => other.id !== doc.id)
        .map((other) => `"${other.name}" (id ${other.id})`), []);
    if (others.length) {
        lines.push(`Other open documents: ${others.join(", ")}`);
    }
    return lines.join("\n");
}

module.exports = {build, documentById, safe, boundsText, round};
