// A small log in the plug-in's data folder: the link's states and unexpected errors, never the token.
// UXP has no console the user can see, so this is where a failure leaves a trace.

const fs = require("fs");

const FILE = "plugin-data:/clak.log";
const KEEP = 300;
let lines = [];

function write(text) {
    lines.push(`${new Date().toISOString()} ${text}`);
    if (lines.length > KEEP) {
        lines = lines.slice(-KEEP);
    }
    try {
        fs.writeFileSync(FILE, lines.join("\n") + "\n", {encoding: "utf-8"});
    } catch (error) {
        // Logging must never break the link.
    }
}

function errorText(error) {
    if (error && error.stack) {
        return String(error.stack);
    }
    return String(error && error.message || error);
}

module.exports = {
    info: (text) => write(text),
    error: (text, error) => write(`${text}: ${errorText(error)}`),
    errorText,
};
