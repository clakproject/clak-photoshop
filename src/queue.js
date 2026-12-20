// Calls run one at a time, in the order they arrive, for every document: Photoshop lets one plug-in
// at a time change documents (a "modal" scope), and a call that waits its turn keeps the order the
// agent meant. A call cancelled by the hub before its turn never runs.

const {core} = require("photoshop");

let tail = Promise.resolve();

// Runs job(call) when its turn comes. call.cancelled tells whether the hub gave up on it;
// call.onCancel(fn) registers what to do if that happens while it runs.
function enqueue(job) {
    const call = {
        cancelled: false,
        started: false,
        _listeners: [],
        onCancel(listener) {
            this._listeners.push(listener);
        },
        cancel() {
            if (this.cancelled) {
                return;
            }
            this.cancelled = true;
            for (const listener of this._listeners) {
                try {
                    listener();
                } catch (error) {
                    // a listener that fails does not stop the others
                }
            }
        },
    };
    const turn = tail.then(async () => {
        if (call.cancelled) {
            return {skipped: true};
        }
        call.started = true;
        return {value: await job(call)};
    });
    // The next call waits for this one to end, however it ends.
    tail = turn.catch(() => undefined);
    return {call, done: turn};
}

class Busy extends Error {}

// Runs body(executionContext) in a modal scope, as Photoshop requires to change a document. With
// historyName, everything it does is one step in the History panel, named so.
async function modal(commandName, body, {documentID, historyName} = {}) {
    try {
        return await core.executeAsModal(async (executionContext) => {
            let suspension = null;
            if (historyName && documentID) {
                suspension = await executionContext.hostControl.suspendHistory({documentID, name: historyName});
            }
            try {
                return await body(executionContext);
            } finally {
                if (suspension !== null) {
                    try {
                        await executionContext.hostControl.resumeHistory(suspension, true);
                    } catch (error) {
                        // the document was closed by the call
                    }
                }
            }
        }, {commandName: `Clak: ${commandName}`, interactive: false});
    } catch (error) {
        // 9 is "host is in a modal state": a dialog is open, or text is being edited.
        if (error && (error.number === 9 || /modal state/i.test(String(error.message)))) {
            throw new Busy(
                "Photoshop is busy: a dialog is open, text is being edited or a tool is in use. " +
                "Ask the user to finish it (Enter or Esc), then try again.");
        }
        throw error;
    }
}

module.exports = {enqueue, modal, Busy};
