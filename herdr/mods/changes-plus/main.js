import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, v_resizable, resizable_panel } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, shared, setShared, home, props, closeOverlay } from "herdr";

// Surfaces come from Herdr (and the panel draws no background of its own);
// only the code colours come from Atom One Dark.
const CODE_COLORS = {
  ansi1: "#e06c75",
  ansi2: "#98c379",
  blocked: "#e5c07b",
};

const MODE_WORKING = "working";
const MODE_COMMIT = "commit";
const MODE_UNPUSHED = "unpushed";
const MODE_LABEL = { [MODE_WORKING]: "Uncommitted", [MODE_COMMIT]: "Last commit", [MODE_UNPUSHED]: "Unpushed" };
const FIND_DEPTH = 3;
const MAX_FILES = 5000;
const MAX_LINES = 200000;
const MAX_LINE_CHARS = 20000;
const MAX_FILE_CHARS = 10000000;
const HEADER_HEIGHT = 42;
const SELECTOR_HEIGHT = 34;
const MENU_TOP = HEADER_HEIGHT + SELECTOR_HEIGHT - 2;
const TAB_WIDTH = 4;
const CHAR_WIDTH = 7;
const ROW_CHROME_WIDTH = 110;

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
const repoKey = (loc) => `${loc.on ?? ""}\0${loc.cwd ?? ""}`;
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;

const SYNTAX = {
  keyword: "#c678dd",
  string: "#98c379",
  comment: "#5c6370",
  function: "#61afef",
  type: "#e5c07b",
  number: "#d19a66",
  constant: "#56b6c2",
};

const KEYWORDS = {
  java: new Set("abstract assert break case catch class const continue default do else enum extends final finally for if implements import instanceof interface long native new package private protected public return short static super switch synchronized this throw throws transient try void volatile while var record sealed permits yield".split(" ")),
  js: new Set("const let var function return if else for while do switch case break continue class extends new this super import export from default async await try catch finally throw typeof instanceof in of delete void yield static get set".split(" ")),
  sql: new Set("select from where and or not null is in like join left right inner outer full on as group by order having limit offset insert into values update set delete create table alter add drop primary key foreign references index view with union all case when then else end exists distinct asc desc begin commit rollback transaction".split(" ")),
  py: new Set("def class return if elif else for while in not and or is import from as with try except finally raise lambda yield pass break continue global nonlocal assert async await del".split(" ")),
  go: new Set("package import func var const type struct interface map chan go defer return if else for range switch case default break continue select nil true false".split(" ")),
  rust: new Set("fn let mut pub use mod struct enum trait impl for while loop if else match return self where as const static async await dyn ref move unsafe crate super true false".split(" ")),
  sh: new Set("if then else elif fi for while do done case esac function return export local echo exit set unset source".split(" ")),
  css: new Set([]), html: new Set([]), text: new Set([]),
};

const EXT_LANG = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js", vue: "js", svelte: "js",
  java: "java", kt: "java", kts: "java", scala: "java", cs: "java",
  sql: "sql", py: "py", go: "go", rs: "rust",
  sh: "sh", bash: "sh", zsh: "sh",
  css: "css", scss: "css", less: "css",
  html: "html", xml: "html", svg: "html",
};

const CONSTANTS = new Set(["true", "false", "null", "undefined", "nil", "None", "True", "False", "this", "self"]);
const STRINGS = '("(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|`(?:\\\\.|[^`\\\\])*`)';
const TOKENIZERS = {};

function langFor(path) {
  if (!path || !path.includes(".")) return "text";
  const ext = path.split(".").pop().toLowerCase();
  return EXT_LANG[ext] ?? "text";
}

function tokenizerFor(lang) {
  if (TOKENIZERS[lang]) return TOKENIZERS[lang];
  const hash = lang === "py" || lang === "sh" || lang === "text";
  const dashes = lang === "sql";
  const comments = [];
  if (hash) comments.push("#[^\\n]*");
  if (dashes) comments.push("--[^\\n]*");
  if (!hash && !dashes) comments.push("//[^\\n]*", "/\\*[\\s\\S]*?\\*/");
  TOKENIZERS[lang] = new RegExp(
    `(${comments.length ? comments.join("|") : "(?!)"})|(${STRINGS})|(\\b\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b)|([A-Za-z_$][\\w$]*)|(\\s+)|([^\\w\\s])`,
    "g",
  );
  return TOKENIZERS[lang];
}

// Splits one line into coloured spans. Not a real parser: comments, strings,
// numbers, keywords, calls, types and constants is enough for a diff view.
function highlight(line, lang) {
  const kw = KEYWORDS[lang] ?? KEYWORDS.text, re = tokenizerFor(lang), spans = [];
  let m;
  re.lastIndex = 0;
  while ((m = re.exec(line))) {
    const text = m[0], comment = m[1], string = m[2], number = m[3], word = m[4];
    let color = null;
    if (comment) color = SYNTAX.comment;
    else if (string) color = SYNTAX.string;
    else if (number) color = SYNTAX.number;
    else if (word) {
      const low = word.toLowerCase();
      if (kw.has(low)) color = CONSTANTS.has(word) ? SYNTAX.constant : SYNTAX.keyword;
      else if (line[m.index + text.length] === "(") color = SYNTAX.function;
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) color = SYNTAX.type;
      else if (/^[A-Z][A-Z0-9_]{2,}$/.test(word)) color = SYNTAX.constant;
    }
    spans.push({ text, color });
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return spans;
}


function basename(path) {
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function shorten(path) {
  const h = home();
  return h && path.startsWith(h) ? "~" + path.slice(h.length) : path;
}

// The focused folder when it is a repo, else the repos anywhere below it.
async function findRepos(cwd, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
  if (top?.code === 0) return [top.stdout.trim()];
  const script = 'find "$1" -maxdepth "$2" -name .git -not -path "*/node_modules/*" -print 2>/dev/null | head -50';
  const r = await exec("sh", ["-c", script, "repos", cwd, String(FIND_DEPTH)], { on }).catch(() => null);
  if (!r || r.code !== 0) return [];
  const roots = [];
  for (const line of r.stdout.split("\n")) {
    const found = line.trim();
    if (!found) continue;
    const root = found.replace(/[/\\]\.git$/, "");
    if (root && !roots.includes(root)) roots.push(root);
  }
  roots.sort((a, b) => a.localeCompare(b));
  return roots;
}

function parseNumstat(stdout) {
  const stats = {};
  for (const entry of stdout.split("\0")) {
    const [a, d, ...parts] = entry.split("\t");
    if (!parts.length) continue;
    const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
    stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
  }
  return stats;
}

// Tabs render wider than one cell; expanding them keeps the measured width in
// step with what is drawn, so long lines scroll instead of being clipped.
function expandTabs(text) {
  if (!text.includes("\t")) return text;
  let out = "", col = 0;
  for (const ch of text) {
    if (ch === "\t") {
      const pad = TAB_WIDTH - (col % TAB_WIDTH);
      out += " ".repeat(pad);
      col += pad;
    } else {
      out += ch;
      col += 1;
    }
  }
  return out;
}

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: expandTabs(line.slice(1) || " ") };
    if (kind === "+") return { kind, number: next++, text: expandTabs(line.slice(1) || " ") };
    if (kind === " ") { old++; return { kind, number: next++, text: expandTabs(line.slice(1) || " ") }; }
    return { kind: "", text: expandTabs(line) };
  });
}

export default class Changes extends View {
  init(_props, cx) {
    this.files = []; this.rows = []; this.diffWidth = 0; this.message = ""; this.handle = cx.focus_handle();
    this.overlay = props()?.overlay ?? null;
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.mode = shared("changes.mode") === MODE_COMMIT ? MODE_COMMIT : shared("changes.mode") === MODE_UNPUSHED ? MODE_UNPUSHED : MODE_WORKING;
    this.splitSize = Number(shared("changes.split")) || 200;
    this.picks = shared("changes.repos") || {};
    this.repos = null; this.repo = null; this.menu = null; this.generation = 0; this.confirm = null;
    this.refresh(cx);
    cx.timer.every(10000, (cx) => this.refresh(cx));
    if (this.overlay) cx.timer.after(50, () => this.handle.focus());
  }

  watch(root, cx) {
    if (this.on || this.mode === MODE_COMMIT || this.watched === root) return;
    this.watched = root;
    const generation = this.generation;
    cx.spawn(async (cx) => {
      try {
        while (this.watched === root) {
          await watchFolder(root);
          if (this.generation === generation || this.repo === root) this.refresh(cx);
        }
      } catch { this.watched = null; }
    });
  }

  reset() {
    this.files = []; this.open = null; this.setLines([]); this.error = null; this.note = null;
    this.limited = false; this.closed = false; this.watched = null; this.upstream = null; this.confirm = null;
  }

  refresh(cx) {
    if (this.loading || this.busy) return;
    const loc = location(), baseKey = JSON.stringify(loc);
    if (baseKey !== this.baseKey) {
      this.baseKey = baseKey; this.repos = null; this.repo = null;
      this.message = ""; this.input.set_value(""); this.reset();
    }
    if (!loc.cwd) return;
    const gen = this.generation = (this.generation || 0) + 1;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const repos = this.repos ?? await findRepos(loc.cwd, loc.on);
        if (gen !== this.generation) return;
        this.repos = repos;
        const remembered = this.picks[repoKey(loc)];
        const chosen = this.repo && repos.includes(this.repo) ? this.repo
          : repos.includes(remembered) ? remembered
          : repos[0] ?? null;
        this.repo = chosen;
        if (!chosen) { this.root = null; this.files = []; this.setLines([]); this.open = null; this.error = "No git repository found in this folder"; return; }
        await this.loadRepo(chosen, loc, gen, cx);
      } catch (e) { if (gen === this.generation) this.error = String(e); }
      finally { if (gen === this.generation) { this.loading = false; cx.notify(); } }
    });
  }

  async loadRepo(root, loc, gen, cx) {
    const on = loc.on, git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
    if (this.mode === MODE_COMMIT) {
      const head = await git(["rev-parse", "--verify", "HEAD"]);
      if (gen !== this.generation) return;
      if (head.code !== 0) {
        this.root = root; this.on = on; this.hasHead = false; this.files = []; this.setLines([]); this.open = null;
        this.error = "No commits yet"; return;
      }
      const nums = await git(["show", "--numstat", "-z", "--format=", "--no-renames", "HEAD"]);
      const names = await git(["show", "--name-status", "-z", "--format=", "--no-renames", "HEAD"]);
      if (nums.code !== 0 || names.code !== 0) throw new Error(nums.stderr || names.stderr || "Cannot read the last commit");
      if (gen !== this.generation) return;
      const stats = parseNumstat(nums.stdout), files = [];
      const fields = names.stdout.split("\0").filter(Boolean);
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const code = fields[i].trim(), path = fields[i + 1];
        const s = code.startsWith("A") ? "A" : code.startsWith("D") ? "D" : code.includes("U") ? "U" : "M";
        files.push({ path, status: s, fresh: false, ...(stats[path] ?? { add: 0, del: 0 }) });
      }
      if (gen !== this.generation) return;
      this.root = root; this.on = on; this.hasHead = true; this.files = files; this.limited = false; this.error = null;
      if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
      if (!this.open && !this.closed && files.length) this.open = files[0].path;
      if (this.open) {
        try { await this.load(this.open, gen); }
        catch { if (gen === this.generation) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
      }
      return;
    }

    if (this.mode === MODE_UNPUSHED) {
      const up = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
      const upstream = up.code === 0 ? up.stdout.trim() : null;
      const head = await git(["rev-parse", "--verify", "HEAD"]);
      const hasHead = head.code === 0;
      if (gen !== this.generation) return;
      const base = upstream || (hasHead ? "HEAD" : null);
      const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
      if (status.code !== 0) throw new Error(status.stderr);
      const stats = {};
      let fields = [];
      if (base) {
        const nums = await git(["diff", base, "--numstat", "-z", "--no-renames"]);
        const names = await git(["diff", base, "--name-status", "-z", "--no-renames"]);
        if (nums.code !== 0 || names.code !== 0) throw new Error(nums.stderr || names.stderr || "Cannot read unpushed changes");
        Object.assign(stats, parseNumstat(nums.stdout));
        fields = names.stdout.split("\0").filter(Boolean);
      } else {
        for (const extra of [["--cached"], []]) {
          const r = await git(["diff", ...extra, "--numstat", "-z", "--no-renames"]);
          if (r.code === 0) Object.assign(stats, parseNumstat(r.stdout));
        }
      }
      if (gen !== this.generation) return;
      const byPath = new Map();
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const code = fields[i].trim(), path = fields[i + 1];
        const s = code.startsWith("A") ? "A" : code.startsWith("D") ? "D" : code.includes("U") ? "U" : "M";
        byPath.set(path, { path, status: s, fresh: false, ...(stats[path] ?? { add: 0, del: 0 }) });
      }
      for (const entry of status.stdout.split("\0").filter(Boolean)) {
        const xy = entry.slice(0, 2), path = entry.slice(3);
        if (byPath.has(path)) continue;
        const fresh = xy === "??";
        const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
        const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
        byPath.set(path, { path, status: s, fresh, ...(stats[path] ?? { add: 0, del: 0 }) });
      }
      const files = Array.from(byPath.values()).slice(0, MAX_FILES);
      this.root = root; this.on = on; this.hasHead = hasHead; this.upstream = upstream;
      this.files = files; this.limited = byPath.size > MAX_FILES;
      this.error = null; this.note = upstream ? null : "No upstream branch — showing everything not committed";
      this.watch(root, cx);
      if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
      if (!this.open && !this.closed && files.length) this.open = files[0].path;
      if (this.open) {
        try { await this.load(this.open, gen); }
        catch { if (gen === this.generation) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
      }
      return;
    }

    const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
    if (status.code !== 0) throw new Error(status.stderr);
    const head = await git(["rev-parse", "--verify", "HEAD"]);
    const results = head.code === 0
      ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])]
      : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
    const stats = {};
    for (const result of results) {
      if (result.code !== 0) throw new Error(result.stderr);
      Object.assign(stats, parseNumstat(result.stdout));
    }
    const files = [];
    const entries = status.stdout.split("\0").filter(Boolean);
    for (const entry of entries.slice(0, MAX_FILES)) {
      const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
      const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
      const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
      files.push({ path, status: s, fresh, ...(stats[path] ?? { add: 0, del: 0 }) });
    }
    if (gen !== this.generation) return;
    this.root = root; this.on = on; this.hasHead = head.code === 0; this.files = files; this.limited = entries.length > MAX_FILES; this.error = null;
    this.watch(root, cx);
    if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
    // The first file's diff shows until you pick another.
    if (!this.open && !this.closed && files.length) this.open = files[0].path;
    if (this.open) {
      try { await this.load(this.open, gen); }
      catch { if (gen === this.generation) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
    }
  }

  async load(path, gen) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    let lines;
    if (this.mode === MODE_COMMIT) {
      const r = await exec("git", [...READ, "show", "--format=", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    } else if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text !== null && !text.includes("\0")) {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, MAX_FILE_CHARS).replace(/\n$/, "").split("\n").slice(0, MAX_LINES).map(l => `+${l}`)];
      } else {
        // readTextFile caps at 1 MiB; ask git instead so big new files still show every line.
        const r = await exec("git", [...READ, "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--", "/dev/null", `${root}/${path}`], { cwd: root, on });
        const all = (r.stdout || "").replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
        if (first >= 0) {
          lines = all.slice(first);
          file.add = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
        } else {
          lines = [text === null ? "Cannot preview this file (binary or unreadable)" : "Binary file · no text diff"];
        }
      }
    } else {
      const diffArgs = this.mode === MODE_UNPUSHED
        ? ["diff", this.upstream || "HEAD"]
        : ["diff", ...(this.hasHead ? ["HEAD"] : [])];
      const r = await exec("git", [...READ, ...diffArgs, "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (this.open === path && this.root === root) this.setLines(lines.slice(0, MAX_LINES).map(line => line.length > MAX_LINE_CHARS ? line.slice(0, MAX_LINE_CHARS) + "… (line truncated)" : line));
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    const widest = this.rows.reduce((n, row) => Math.max(n, row.text.length), 0);
    this.diffWidth = Math.max(300, widest * CHAR_WIDTH + ROW_CHROME_WIDTH);
  }

  pick(path, cx) {
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const gen = this.generation;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, gen); }
      catch (e) { if (this.open === path) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  chooseRepo(root, cx) {
    const loc = location();
    const picks = { ...(shared("changes.repos") || {}) };
    picks[repoKey(loc)] = root;
    setShared("changes.repos", picks);
    this.picks = picks; this.repo = root; this.menu = null;
    this.reset(); this.loading = false; this.generation++; this.refresh(cx); cx.notify();
  }

  chooseMode(mode, cx) {
    setShared("changes.mode", mode);
    this.mode = mode; this.menu = null;
    this.reset(); this.loading = false; this.generation++; this.refresh(cx); cx.notify();
  }

  askDiscard(file, cx) {
    this.confirm = { label: `Discard changes in ${basename(file.path)}?`, paths: [file.path] };
    cx.notify();
  }

  askDiscardAll(cx) {
    const n = this.files.length;
    this.confirm = { label: `Discard all ${n} uncommitted change${n === 1 ? "" : "s"}? This cannot be undone.`, paths: null };
    cx.notify();
  }

  discard(paths, cx) {
    if (!this.root || this.busy || this.loading || this.mode !== MODE_WORKING) return;
    const root = this.root, on = this.on, generation = this.generation;
    this.busy = true; this.note = null; this.confirm = null;
    cx.spawn(async (cx) => {
      try {
        if (!paths) {
          const head = await exec("git", ["rev-parse", "--verify", "HEAD"], { cwd: root, on });
          if (head.code === 0) {
            const r = await exec("git", ["restore", "--source=HEAD", "--staged", "--worktree", "--", "."], { cwd: root, on });
            if (r.code !== 0) throw new Error(r.stderr);
          } else {
            const r = await exec("git", ["rm", "-r", "--cached", "-q", "--", "."], { cwd: root, on });
            if (r.code !== 0) throw new Error(r.stderr);
          }
          const c = await exec("git", ["clean", "-f", "-d"], { cwd: root, on });
          if (c.code !== 0) throw new Error(c.stderr);
        } else {
          for (const path of paths) {
            const file = this.files.find((f) => f.path === path);
            let r;
            if (file?.fresh) {
              r = await exec("git", ["clean", "-f", "-d", "--", path], { cwd: root, on });
            } else {
              const inHead = await exec("git", ["cat-file", "-e", `HEAD:${path}`], { cwd: root, on });
              if (inHead.code === 0) {
                r = await exec("git", ["restore", "--source=HEAD", "--staged", "--worktree", "--", path], { cwd: root, on });
              } else {
                await exec("git", ["reset", "-q", "--", path], { cwd: root, on });
                r = await exec("git", ["clean", "-f", "-d", "--", path], { cwd: root, on });
              }
            }
            if (r.code !== 0) throw new Error(r.stderr);
          }
        }
      } catch (e) { if (generation === this.generation) this.note = `Discard failed: ${e}`; }
      finally { this.busy = false; if (generation === this.generation) this.refresh(cx); cx.notify(); }
    });
    cx.notify();
  }

  toggleMenu(menu, cx) {
    if (menu === "repos" && (this.repos?.length ?? 0) <= 1) return;
    this.menu = this.menu === menu ? null : menu;
    cx.notify();
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.mode !== MODE_WORKING) return;
    const root = this.root, on = this.on, generation = this.generation, message = this.message.trim();
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of [["add", "-A"], ["commit", "-m", message]]) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (generation === this.generation) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (generation === this.generation) this.note = `Commit failed: ${e}`; }
      finally { this.busy = false; this.refresh(cx); cx.notify(); }
    });
    cx.notify();
  }

  diffRow({ kind, number, text }, t, lang) {
    if (kind === "@") return div().w_full().px(12).h(20).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    const sign = kind === "+" ? "+" : kind === "-" ? "\u2212" : "";
    return h_flex().w_full().h(20).flex_none().gap(8).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(30).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().w(10).flex_none().text_color(kind === "+" ? t.ansi2 : kind === "-" ? t.ansi1 : t.dim).child(sign))
      .child(h_flex().flex_1().min_w(0).gap(0).children(highlight(text, lang).map((span) =>
        div().flex_none().when(Boolean(span.color), (e) => e.text_color(span.color)).child(span.text))));
  }

  chip(id, label, open, chevron, onClick, t) {
    return h_flex().id(id).h(22).flex_none().max_w(180).px(7).gap(4).items_center().rounded(6)
      .when(chevron, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .border_1().border_color(open ? t.accent : t.border).bg(open ? t.selected : t.raised)
      .child(div().min_w(0).truncate().text_size(11).text_color(open ? t.foreground : t.muted).child(label))
      .when(chevron, (e) => e.child(div().text_size(9).text_color(t.dim).child("▾")));
  }

  menuRow(id, label, hint, selected, onClick, t) {
    return h_flex().id(id).h(26).flex_none().px(7).gap(8).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
      .when(selected, (e) => e.bg(t.selected))
      .on_click((_e, cx) => onClick(cx))
      .child(div().flex_1().min_w(0).truncate().text_size(11).child(label))
      .when(Boolean(hint), (e) => e.child(div().max_w(150).min_w(0).truncate().text_size(10).text_color(t.dim).child(hint)));
  }

  render(cx) {
    if (key() !== this.baseKey) this.refresh(cx);
    const t = { ...theme(), ...CODE_COLORS }, lang = langFor(this.open), add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading);
    const repoName = this.repo ? basename(this.repo) : this.repos ? "No repo" : "…";
    const empty = this.error
      || (this.loading ? "Loading changes…"
        : !this.repo ? "No git repository found in this folder"
        : this.mode === MODE_COMMIT ? "No changes in the last commit"
        : this.mode === MODE_UNPUSHED ? "No unpushed or uncommitted changes"
        : "No uncommitted changes");
    return v_flex().id("changes").size_full().min_h(0).relative().rounded(10).overflow_hidden().border_1().border_color(t.border).when(Boolean(this.overlay), (e) => e.bg(t.background)).text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.menu) { this.menu = null; cx.stop_propagation(); cx.notify(); return; }
        if (this.confirm) { this.confirm = null; cx.stop_propagation(); cx.notify(); return; }
        if (this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); return; }
        if (this.overlay) { closeOverlay(this.overlay); cx.stop_propagation(); }
      })
      .child(h_flex().h(HEADER_HEIGHT).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Changes"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${this.files.length} files`))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`))
        .when(Boolean(this.overlay), (e) => e.child(div().id("changes-close").size(22).flex_none().flex().items_center().justify_center().rounded(6).text_size(12).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, _cx) => closeOverlay(this.overlay)).child("✕"))))
      .child(h_flex().h(SELECTOR_HEIGHT).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
        .child(this.chip("changes-repo", repoName, this.menu === "repos", (this.repos?.length ?? 0) > 1, (_cx) => this.toggleMenu("repos", _cx), t))
        .child(this.chip("changes-mode", MODE_LABEL[this.mode], this.menu === "mode", true, (_cx) => this.toggleMenu("mode", _cx), t))
        .child(div().flex_1())
        .when(this.mode === MODE_WORKING && this.files.length > 0, (e) => e.child(div().id("discard-all").h(22).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(11).text_color(t.ansi1).on_click((_e, cx) => this.askDiscardAll(cx)).child("Discard all"))))
      .child(v_resizable("changes-split").flex_1().min_h(0).w_full()
        .on_resize((sizes, _cx) => { this.splitSize = sizes[0]; setShared("changes.split", sizes[0]); })
        .child(resizable_panel().size(this.splitSize).size_range(80, 800).w_full()
          .child(v_flex().id("changes-list").size_full().overflow_y_scrollbar().p(6).children(this.files.map((f) => {
            const parts = f.path.split("/"), name = parts.pop();
            return h_flex().id(`change-${f.path}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().when(this.open === f.path, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pick(f.path, cx))
              .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
              .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
              .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)))
              .when(this.mode === MODE_WORKING, (e) => e.child(div().id(`discard-${f.path}`).w(16).flex_none().text_center().text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.ansi1)).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); this.askDiscard(f, cx); }).child("✕")));
          })).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(empty)))
            .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child(`Showing the first ${MAX_FILES.toLocaleString("en-US")} changed files`)))))
        .child(resizable_panel().w_full()
          .child(div().size_full().relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(11)
            .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
              .child(div().w_full().min_w(this.diffWidth).h_full().child(v_virtual_list("changes-diff", this.rows.length, 20, (i) => String(i),
                (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, lang))).size_full())))
            .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
            .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_color(t.dim).child("Select a file to view its changes"))))))
      .when(Boolean(this.confirm), (e) => e.child(h_flex().id("discard-confirm").flex_none().px(10).py(8).gap(8).items_center().border_t(1).border_color(t.border).bg(t.raised)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.foreground).child(this.confirm.label))
        .child(div().id("discard-cancel").h(26).px(10).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(11).text_color(t.muted).on_click((_e, cx) => { this.confirm = null; cx.notify(); }).child("Cancel"))
        .child(div().id("discard-yes").h(26).px(10).flex().items_center().rounded(6).bg(t.ansi1).cursor_pointer().hover((s) => s.opacity(0.88)).text_size(11).text_color(t.background).on_click((_e, cx) => this.discard(this.confirm.paths, cx)).child("Discard"))))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .when(this.mode === MODE_WORKING, el => el.child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Committing…" : "Commit"))))
      .when(this.menu === "repos", (e) => e.child(div().id("changes-repo-menu").absolute().top(MENU_TOP).left(8).w(260).rounded(8).bg(t.popover).border_1().border_color(t.border)
        .child(div().max_h(240).overflow_y_scrollbar().p(4).children((this.repos ?? []).map((r) => this.menuRow(`repo-${r}`, basename(r), shorten(r), r === this.repo, (_cx) => this.chooseRepo(r, _cx), t))))))
      .when(this.menu === "mode", (e) => e.child(div().id("changes-mode-menu").absolute().top(MENU_TOP).left(8).w(200).p(4).rounded(8).bg(t.popover).border_1().border_color(t.border)
        .children([MODE_WORKING, MODE_COMMIT, MODE_UNPUSHED].map((m) => this.menuRow(`mode-${m}`, MODE_LABEL[m], m === MODE_COMMIT ? "HEAD vs HEAD~1" : m === MODE_UNPUSHED ? "upstream + working tree" : null, m === this.mode, (_cx) => this.chooseMode(m, _cx), t)))));
  }
}
