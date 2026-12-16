// Reports opencode agent state to the Herdr app via OSC 7501 on the pane TTY.
// Only active inside the Herdr app (HC_TERMINAL_SOCKET). The standalone
// `herdr` integration keeps using its own socket plugin.
import fs from "node:fs";

const APP_NAME = "opencode";
const TTY_PATH = "/dev/tty";
const OSC_START = "\x1b]7501;";
const ST = "\x1b\\";

const STATE_BY_STATUS = new Map([
  ["idle", "idle"],
  ["active", "working"],
  ["busy", "working"],
  ["pending", "working"],
  ["retry", "working"],
  ["running", "working"],
  ["streaming", "working"],
  ["working", "working"],
]);

let ttyFd;
let currentState;

function openTty() {
  if (ttyFd !== undefined) return ttyFd;
  try {
    ttyFd = fs.openSync(TTY_PATH, "w");
  } catch {
    ttyFd = -1;
  }
  return ttyFd;
}

function send(state, kind) {
  if (!process.env.HC_TERMINAL_SOCKET) return;
  if (state === currentState) return;
  const fd = openTty();
  if (fd < 0) return;
  let payload = `state=${state}:app=${APP_NAME}`;
  if (kind) payload += `:kind=${kind}`;
  try {
    fs.writeSync(fd, `${OSC_START}${payload}${ST}`);
    currentState = state;
  } catch {
    ttyFd = undefined;
  }
}

function stateFromStatus(status) {
  const kind = typeof status === "string" ? status : status?.type;
  return typeof kind === "string" ? STATE_BY_STATUS.get(kind.toLowerCase()) : undefined;
}

const plugin = async () => {
  if (!process.env.HC_TERMINAL_SOCKET) return {};
  send("idle");
  return {
    "chat.message": async () => {
      send("working");
    },
    event: async ({ event }) => {
      const type = event?.type;
      const properties = event?.properties ?? {};
      switch (type) {
        case "session.status": {
          const state = stateFromStatus(properties.status);
          if (state) send(state);
          break;
        }
        case "session.idle":
          send("idle");
          break;
        case "tool.execute.before":
        case "tool.execute.after":
        case "permission.replied":
        case "question.replied":
        case "question.rejected":
        case "session.compacted":
          send("working");
          break;
        case "permission.asked":
          send("blocked", "permission");
          break;
        case "question.asked":
          send("blocked", "question");
          break;
        case "session.error":
          send("error");
          break;
        default:
          break;
      }
    },
  };
};

export default {
  id: "herdr.app.opencode",
  server: plugin,
  setup() {},
};
