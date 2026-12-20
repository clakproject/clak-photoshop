// The Clak panel: the connection's state, the document in front, who is using Photoshop, and the
// user's commands. Loaded when Photoshop starts, with or without the panel on screen.

const hub = require("./hub.js");
const log = require("./log.js");
const session = require("./session.js");
const {safe} = require("./summary.js");

const STARTUP_KEY = "connectAtStart";

function connectAtStart() {
    try {
        return localStorage.getItem(STARTUP_KEY) !== "false";
    } catch (error) {
        return true;
    }
}

function setConnectAtStart(value) {
    try {
        localStorage.setItem(STARTUP_KEY, value ? "true" : "false");
    } catch (error) {
        // the option then lasts until Photoshop quits
    }
}

const element = (id) => document.getElementById(id);

function note(text) {
    element("note").textContent = text || "";
}

function add(parent, className, text) {
    const child = document.createElement("div");
    child.className = className;
    child.textContent = text;
    parent.appendChild(child);
    return child;
}

function render() {
    const link = session.link;
    const docs = session.documents();
    const front = session.activeDocument();

    let status;
    let dot = "";
    if (!session.enabled) {
        status = session.problem || "Not connected: agents cannot see Photoshop.";
        dot = session.problem ? "problem" : "";
    } else if (!link || link.state === hub.CONNECTING) {
        status = "Connecting…";
        dot = "waiting";
    } else if (link.state === hub.WAITING) {
        status = "Waiting for permission in Clak…";
        dot = "waiting";
    } else if (link.state === hub.CONNECTED) {
        status = "Connected: agents can use Photoshop.";
        dot = link.users.size ? "busy" : "on";
    } else if (hub.currentPort() === null) {
        // The link comes back by itself when Clak does.
        status = "Clak isn't running: open it, and Photoshop connects as soon as it is.";
        dot = "problem";
    } else {
        status = link.problem || "Not connected.";
        dot = "problem";
    }
    element("status").textContent = status;
    element("dot").className = "dot" + (dot ? " " + dot : "");

    const box = element("details");
    while (box.firstChild) {
        box.removeChild(box.firstChild);
    }
    box.style.display = "none";
    if (session.enabled && link && link.state === hub.CONNECTED) {
        box.style.display = "block";
        add(box, "command", `clak ${link.name}`);
        add(box, "name", front ? front.name : "No document open");
        if (docs.length > 1) {
            add(box, "detail", `${docs.length} documents open`);
        }
        const agents = Array.from(new Set(link.users.values()));
        add(box, "detail", agents.length ? `Used by ${agents.join(", ")}` : "No agent is using it");
    }
    element("connect").disabled = session.enabled;
    element("disconnect").disabled = !session.enabled;
    element("copy").disabled = !(link && link.state === hub.CONNECTED);
}

async function copyCommand() {
    const link = session.link;
    if (!link || link.state !== hub.CONNECTED || !link.name) {
        note("Photoshop isn't connected yet.");
        return;
    }
    const command = `clak ${link.name} -h`;
    try {
        await navigator.clipboard.setContent({"text/plain": command});
        note(`Copied: ${command}`);
    } catch (error) {
        note(`Copy this: ${command}`);
    }
}


function wire() {
    element("connect").addEventListener("click", () => {
        note("");
        session.connect();
    });
    element("disconnect").addEventListener("click", () => {
        note("");
        session.disconnect();
    });
    element("copy").addEventListener("click", () => copyCommand());
    const startup = element("startup");
    startup.checked = connectAtStart();
    startup.addEventListener("change", (event) => setConnectAtStart(Boolean(event.target.checked)));
}

try {
    wire();
    session.onChange(() => render());
    session.start();
    log.info(`Photoshop ${safe(() => require("uxp").host.version, "?")}: Clak extension loaded`);
    if (connectAtStart()) {
        session.connect();
    } else {
        render();
    }
} catch (error) {
    log.error("start", error);
    try {
        element("status").textContent = `The Clak extension did not start: ${error && error.message || error}`;
    } catch (ignored) {
        // no panel to show it in
    }
}
