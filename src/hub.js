// The link to Clak: one WebSocket on 127.0.0.1 to the hub, for the whole of Photoshop.
//
// Photoshop registers itself and its tools with the hub; agents (Claude Code, Codex, ...) use them
// through the `clak` command line, and the hub asks the user for permission with its own windows:
// the first time Photoshop connects, and for each agent that wants to use it. Photoshop decides
// nothing about permissions, it is only told (granted, revoked).

const fs = require("fs");
const os = require("os");

const log = require("./log.js");

const APP = "Photoshop";
const PROTOCOL = 1;

// The link's states, as the panel shows them.
const OFF = "off";
const CONNECTING = "connecting";
const WAITING = "waiting"; // the hub is asking the user whether Photoshop may connect
const CONNECTED = "connected";

class HubUnavailable extends Error {}

function separator() {
    return os.platform() === "win32" ? "\\" : "/";
}

// The hub's folder. UXP gives plug-ins no environment variables, so CLAK_HOME cannot move it.
function home() {
    return os.homedir() + separator() + ".clak";
}

// The hub's port and token, from the file only this user can read. Read at every connection.
function address() {
    const file = home() + separator() + "daemon.json";
    let settings;
    try {
        settings = JSON.parse(fs.readFileSync(file, {encoding: "utf-8"}));
    } catch (error) {
        throw new HubUnavailable("Clak isn't running: open it, then connect again.");
    }
    const port = Number(settings && settings.ws_port);
    if (!Number.isInteger(port) || port <= 0 || typeof settings.token !== "string") {
        throw new HubUnavailable("Clak isn't running: open it, then connect again.");
    }
    const protocol = settings.protocol === undefined ? 1 : settings.protocol;
    if (protocol !== PROTOCOL) {
        throw new HubUnavailable(
            `This Clak speaks protocol ${protocol} and this extension ${PROTOCOL}: update the one that is older.`);
    }
    return {port, token: settings.token};
}

// The hub's port right now, or null: lets the session notice that Clak is back.
function currentPort() {
    try {
        return address().port;
    } catch (error) {
        return null;
    }
}

function randomHex(length) {
    let text = "";
    while (text.length < length) {
        text += Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
    }
    return text.slice(0, length);
}

const DENIED = {
    user: "You did not allow Photoshop to connect to Clak. Connect again to be asked again.",
    no_answer: "Nobody answered Clak's question in time. Connect again to be asked again.",
    no_prompt: "Clak has no window to ask you in: open the Clak app, then connect again.",
};

// One connection of Photoshop to the hub. The resource is Photoshop, not a document: the tools open,
// close and switch documents, and the title follows the one in front, so agents keep their
// permissions while documents come and go.
class Link {
    // handlers: {changed(link), call(link, message), cancel(link, callId)}
    constructor(title, tools, handlers) {
        this.title = title;
        this._sentTitle = null; // the title the hub knows
        this.instanceId = "inst_" + randomHex(12);
        this.state = CONNECTING;
        this.name = null; // how agents call it: clak <name> ...
        this.users = new Map(); // grant id -> agent
        this.problem = null; // why the link ended, if it did not end on purpose
        this.denied = false;
        this.port = null;
        this._tools = tools;
        this._handlers = handlers;
        this._socket = null;
        this._closing = false;
    }

    get live() {
        return this.state !== OFF;
    }

    start() {
        let hub;
        try {
            hub = address();
        } catch (error) {
            this._end(error.message);
            return;
        }
        this.port = hub.port;
        let socket;
        try {
            socket = new WebSocket(`ws://127.0.0.1:${hub.port}/`);
        } catch (error) {
            this._end("Clak does not answer: it may have been closed. Open it, then connect again.");
            return;
        }
        this._socket = socket;
        socket.onopen = () => {
            if (this._closing) {
                socket.close();
                return;
            }
            this._sentTitle = this.title;
            this._send({
                type: "register",
                protocol: PROTOCOL,
                token: hub.token,
                resource: {app: APP, title: this.title, instance_id: this.instanceId},
                tools: this._tools.list,
                instructions: this._tools.instructions,
            });
        };
        socket.onmessage = (event) => {
            let message;
            try {
                message = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
            } catch (error) {
                return; // not for us: unknown and malformed messages are ignored
            }
            if (message && typeof message === "object" && !Array.isArray(message)) {
                try {
                    this._handle(message);
                } catch (error) {
                    log.error("message from Clak", error);
                }
            }
        };
        socket.onerror = () => {
            if (this.state === CONNECTING && !this._closing) {
                this.problem = "Clak does not answer: it may have been closed. Open it, then connect again.";
            }
        };
        socket.onclose = () => {
            if (this._closing) {
                this._end(null);
            } else if (this.problem) {
                this._end(this.problem);
            } else {
                this._end("Clak closed the connection.");
            }
        };
    }

    _end(problem) {
        const wasOff = this.state === OFF;
        this.state = OFF;
        this.users = new Map();
        if (problem && !this._closing) {
            this.problem = problem;
        }
        this._socket = null;
        if (!wasOff) {
            log.info(`link ended${this.problem ? ": " + this.problem : ""}`);
        }
        this._changed();
    }

    _changed() {
        try {
            this._handlers.changed(this);
        } catch (error) {
            log.error("panel update", error);
        }
    }

    _handle(message) {
        switch (message.type) {
            case "waiting":
                this.state = WAITING;
                break;
            case "registered":
                this.state = CONNECTED;
                this.name = typeof message.name === "string" ? message.name : null;
                log.info(`connected as ${this.name}`);
                // The document in front changed while the user was asked: the hub has the old title.
                this._sendTitle();
                break;
            case "denied":
                this.denied = true;
                this.problem = DENIED[message.reason] || DENIED.no_answer;
                break;
            case "granted": {
                const agent = message.harness || "an agent";
                this.users = new Map(this.users);
                this.users.set(String(message.grant_id || ""), agent);
                log.info(`${agent} may use Photoshop`);
                break;
            }
            case "revoked": {
                const grant = String(message.grant_id || "");
                const agent = this.users.get(grant);
                this.users = new Map(this.users);
                this.users.delete(grant);
                if (agent) {
                    log.info(`${agent} may no longer use Photoshop`);
                }
                break;
            }
            case "call":
                this._handlers.call(this, message);
                return;
            case "cancel":
                this._handlers.cancel(this, message.call_id);
                return;
            case "error":
                this.problem = `Clak refused the connection: ${message.error}`;
                break;
            default:
                return; // newer hubs may send what this version does not know
        }
        this._changed();
    }

    _send(message) {
        const socket = this._socket;
        if (!socket || socket.readyState !== 1) {
            return false;
        }
        try {
            socket.send(JSON.stringify(message));
            return true;
        } catch (error) {
            log.error("send to Clak", error);
            return false;
        }
    }

    reply(callId, content, isError) {
        this._send({type: "result", call_id: callId, content, is_error: Boolean(isError)});
    }

    // Another document is in front, or it was saved under another name: agents see the new title,
    // and keep their permissions (the resource is still this Photoshop).
    rename(title) {
        if (title === this.title) {
            return;
        }
        this.title = title;
        this._sendTitle();
        this._changed();
    }

    _sendTitle() {
        if (this.state === CONNECTED && this._sentTitle !== this.title && this._send({type: "resource_changed", title: this.title})) {
            this._sentTitle = this.title;
        }
    }

    // Leaves the hub: agents stop seeing Photoshop and their permissions end.
    close(reason) {
        if (this._closing) {
            return;
        }
        this._closing = true;
        const socket = this._socket;
        if (socket) {
            this._send({type: "close", reason: reason || "resource_closed"});
            try {
                socket.close(1000);
            } catch (error) {
                // already closed
            }
        }
        this._end(null);
    }
}

module.exports = {APP, OFF, CONNECTING, WAITING, CONNECTED, Link, HubUnavailable, home, currentPort};
