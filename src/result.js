// A tool failure the agent can act on: its message is the whole result, with no stack trace.
class ToolError extends Error {}

module.exports = {ToolError};
