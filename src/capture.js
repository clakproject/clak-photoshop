// capture_document: an image of the document as it looks (all visible layers), or of one layer.
// Read from Photoshop's pixels at the size asked, converted to sRGB, encoded as JPEG.

const {imaging} = require("photoshop");

const {modal} = require("./queue.js");
const {documentById, safe, round} = require("./summary.js");
const {ToolError} = require("./result.js");

const DEFAULT_LONG_SIDE = 1280;
const MIN_LONG_SIDE = 64;
const MAX_LONG_SIDE = 2400;

function findLayer(layers, wanted) {
    for (const layer of layers) {
        if (layer.id === wanted || layer.name === wanted) {
            return layer;
        }
        const children = safe(() => layer.layers, null);
        if (children) {
            const found = findLayer(children, wanted);
            if (found) {
                return found;
            }
        }
    }
    return null;
}

function layerByReference(doc, reference) {
    const numeric = typeof reference === "number" ? reference : /^\d+$/.test(reference) ? Number(reference) : null;
    const layer = (numeric !== null && findLayer(doc.layers, numeric)) || findLayer(doc.layers, String(reference));
    if (!layer) {
        throw new ToolError(`No layer "${reference}" in ${doc.name}: get_document_summary lists the layers with their ids.`);
    }
    return layer;
}

async function capture(documentId, layerReference, longSide) {
    const doc = documentById(documentId);
    if (!doc) {
        throw new ToolError("The document was closed.");
    }
    const side = Math.min(Math.max(Math.round(longSide), MIN_LONG_SIDE), MAX_LONG_SIDE);
    const layer = layerReference === undefined || layerReference === null || layerReference === ""
        ? null : layerByReference(doc, layerReference);

    let width = doc.width;
    let height = doc.height;
    if (layer) {
        const bounds = layer.bounds;
        width = bounds.right - bounds.left;
        height = bounds.bottom - bounds.top;
        if (width <= 0 || height <= 0) {
            throw new ToolError(`Layer "${layer.name}" is empty: it has no pixels to show.`);
        }
    }
    const scale = Math.min(1, side / Math.max(width, height));
    const targetSize = {width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale))};

    const jpeg = await modal("capture", async () => {
        const options = {
            documentID: documentId,
            targetSize,
            componentSize: 8,
            colorSpace: "RGB",
            colorProfile: "sRGB IEC61966-2.1",
            applyAlpha: true,
        };
        if (layer) {
            options.layerID = layer.id;
        }
        const pixels = await imaging.getPixels(options);
        try {
            return await imaging.encodeImageData({imageData: pixels.imageData, base64: true});
        } finally {
            pixels.imageData.dispose();
        }
    });
    const what = layer ? `layer "${layer.name}" [${layer.id}]` : doc.name;
    const note = scale < 1 ? `, scaled to ${round(scale * 100, 1)}%` : "";
    return {
        content: [
            {type: "image", data: jpeg, mimeType: "image/jpeg"},
            {type: "text", text: `${what}: ${targetSize.width}×${targetSize.height} px${note} (document ${doc.width}×${doc.height} px).`},
        ],
    };
}

module.exports = {capture, layerByReference, DEFAULT_LONG_SIDE, MIN_LONG_SIDE, MAX_LONG_SIDE};
