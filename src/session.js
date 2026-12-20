// Photoshop's connection to Clak: one link for the whole application, with or without documents
// open. Its title follows the document in front ("Photoshop" when none is open), so agents keep their
// permissions while the user, or an agent, opens, closes and switches documents. The title follows
// Photoshop's notifications, and a short poll catches what they miss.

const {app, action} = require("photoshop");

const hub = require("./hub.js");
const log = require("./log.js");
const queue = require("./queue.js");
const runner = require("./runner.js");
const tools = require("./tools.js");
const {safe} = require("./summary.js");

const TOOLS = {list: tools.DEFINITIONS, instructions: tools.INSTRUCTIONS};
const POLL_MS = 1500;
const EVENTS = ["open", "close", "make", "save", "select", "duplicate", "placedLayerEditContents", "revert"];

class Session {
    constructor() {
        this.enabled = false;
        this.problem = null; // why the connection is off, when it is not the user's choice
        this.link = null;
        this._calls = new Map(); // call id -> queued call, until its result is sent
        this._listeners = [];
        this._scheduled = false;
    }

    onChange(listener) {
        this._listeners.push(listener);
    }

    _changed() {
        for (const listener of this._listeners) {
            try {
                listener(this);
            } catch (error) {
                log.error("panel update", error);
            }
        }
    }

    start() {
        try {
            action.addNotificationListener(EVENTS, () => this.soon());
        } catch (error) {
            log.error("notifications", error);
        }
        setInterval(() => this.reconcile(), POLL_MS);
    }

    soon() {
        if (this._scheduled) {
            return;
        }
        this._scheduled = true;
        setTimeout(() => {
            this._scheduled = false;
            this.reconcile();
        }, 50);
    }

    connect() {
        this.enabled = true;
        this.problem = null;
        // A link that ended stays off until the user asks again: now they did.
        if (this.link && !this.link.live) {
            this.link = null;
        }
        log.info("connect");
        this.reconcile();
    }

    disconnect() {
        this.enabled = false;
        if (this.link) {
            this.link.close("user_disconnected");
            this.link = null;
        }
        log.info("disconnect");
        this._changed();
    }

    documents() {
        return safe(() => Array.from(app.documents).map((doc) => ({id: doc.id, name: doc.name})), []);
    }

    activeDocument() {
        return safe(() => {
            const doc = app.activeDocument;
            return doc ? {id: doc.id, name: doc.name} : null;
        }, null);
    }

    // What agents and the user see next to "Photoshop": the document in front.
    title() {
        const active = this.activeDocument();
        return active ? active.name : hub.APP;
    }

    reconcile() {
        const link = this.link;
        if (link && link.denied) {
            this.enabled = false;
            this.problem = link.problem;
            link.close("user_disconnected");
            this.link = null;
        } else if (this.enabled) {
            if (link && link.live) {
                link.rename(this.title());
            } else if (!link) {
                this._startLink();
            } else {
                // A link that ended is tried again only when Clak is back: a new hub has a new port.
                const port = hub.currentPort();
                if (port !== null && port !== link.port) {
                    this._startLink();
                }
            }
        }
        this._changed();
    }

    _startLink() {
        const link = new hub.Link(this.title(), TOOLS, {
            changed: () => this._linkChanged(),
            call: (owner, message) => this._call(owner, message),
            cancel: (owner, callId) => this._cancel(callId),
        });
        this.link = link;
        // A new connection is a new session for agents: what earlier scripts kept is gone.
        runner.reset();
        log.info("connecting");
        link.start();
    }

    _linkChanged() {
        this.soon();
        this._changed();
    }

    _call(link, message) {
        const callId = message.call_id;
        const name = message.tool;
        const args = message.arguments && typeof message.arguments === "object" && !Array.isArray(message.arguments)
            ? message.arguments : {};
        if (!tools.exists(name)) {
            link.reply(callId, [{type: "text", text: `Unknown tool: ${name}`}], true);
            return;
        }
        const {call, done} = queue.enqueue((queued) => tools.call(name, args, queued));
        this._calls.set(callId, call);
        // The call may have opened, closed or switched documents: the hub has the new title before the
        // agent has the result.
        const retitle = () => {
            if (link.live) {
                link.rename(this.title());
            }
        };
        done.then((outcome) => {
            retitle();
            if (!outcome.skipped) {
                link.reply(callId, outcome.value.content, outcome.value.isError);
            }
        }, (error) => {
            retitle();
            log.error(`${name} failed`, error);
            link.reply(callId, [{type: "text", text: "The tool failed unexpectedly:\n" + log.errorText(error)}], true);
        }).finally(() => {
            this._calls.delete(callId);
            this.soon();
        });
    }

    _cancel(callId) {
        const call = this._calls.get(callId);
        if (call) {
            call.cancel();
        }
    }
}

module.exports = new Session();
