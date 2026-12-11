# opencode-ratchet

Ratchet inside [OpenCode](https://opencode.ai): three slash commands and a fail-closed guard in
front of the commands that publish.

The guard calls the same `ratchet` CLI as CI, so `ratchet.yaml` remains the only place release
policy is configured. The plugin checks that `ratchet.yaml` exists; it never writes repository
config.

## Install

```bash
npm install --save-dev @ratchet-dev/opencode-ratchet
```

This package declares `@ratchet-dev/cli` 0.3.0 or newer as a peer dependency. If your package
manager does not install peers, add the CLI yourself (`npm install -g @ratchet-dev/cli` or
`npm install --save-dev @ratchet-dev/cli@>=0.3.0`); the plugin shells out to it.

Enable it in `opencode.jsonc`. OpenCode installs npm plugins with Bun at startup ([Configure
plugins](https://opencode.ai/docs/plugins/)):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "@ratchet-dev/opencode-ratchet",
      "options": { "binary": "ratchet", "timeoutMs": 120000 }
    }
  ]
}
```

A local checkout still works: copy this directory to `.opencode/plugins/opencode-ratchet` (OpenCode
v2 discovers package directories there) or point at it with `"package": "./plugins/opencode-ratchet"`.
Relative paths resolve from the config file.

The plugin is active only when the project root has `ratchet.yaml`.

| Option | Default | Meaning |
| --- | --- | --- |
| `binary` | auto | Path to the `ratchet` executable. Without it the plugin tries `node_modules/.bin/ratchet`, then `dist/ratchet`, then `ratchet` on `PATH`. |
| `timeoutMs` | `120000` | How long a CLI call may run before the guard refuses. `/ratchet-tick` uses the same value; raise it for large repositories. |

The CLI needs a GitHub token in the OpenCode process environment: `RATCHET_GITHUB_TOKEN`, `GH_TOKEN`,
or `GITHUB_TOKEN`, with `contents:read` and `actions:read`. Without one the gate exits 5 and the
guard refuses the publish (fail closed).

### Package layout

OpenCode loads each plugin part from the package `exports`, and its documented package layout uses
TypeScript entries (`"exports": { ".": "./src/index.ts" }`, `files: ["src", "dist"]`). This package
therefore ships `index.ts` and `src/*.ts` with no build step, and its server part is the default
export of `index.ts`: `Plugin.define({ id: "ratchet", setup })`, the same object shape `define`
returns. See [Building plugins](https://opencode.ai/docs/build/plugins/) and [Load
plugins](https://opencode.ai/docs/plugins/#load).

## Commands

| Command | Output |
| --- | --- |
| `/ratchet-gate [<sha\|ref>] [--tag <tag>] [--workflow <name>] [--event <event>] [--pr <n>] [--no-require-ancestor]` | Runs `ratchet gate verify` and puts the verdict into the session. A ref is resolved to a full SHA first; a short SHA never reaches the gate. Failures keep the `why / where / what / how` block. |
| `/ratchet-doctor [--offline] [--strict]` | Runs `ratchet doctor`, one line per check plus the four-part errors. |
| `/ratchet-tick [--dry-run] [--since <iso>] [--until <iso>] [--source <name>] [--report-dir <path>] [--allow-dirty]` | Runs one deterministic tick, lists candidates by signal and class, and prints every path it wrote (or says it wrote nothing on a dry run). |

Arguments after the command name are parsed by the plugin; unknown flags are rejected with the
accepted shape rather than forwarded blindly.

## Guard

`ctx.tool.hook("execute.before")` runs before a `shell` (or `bash`) tool call. The command string is
tokenised and each simple command is classified. A publish intent is refused unless the gate exits 0
for the exact tree that would become permanent:

| Intent | Gate |
| --- | --- |
| `git tag <name> [ref]` | `gate verify --sha <ref or HEAD> --tag <name>` |
| `gh release create <tag>` with an existing local tag | `gate verify --sha <tag's commit>` |
| `gh release create <tag> --target <full sha>` | `gate verify --sha <target> --tag <tag>` |
| `npm publish`, `pnpm publish`, `yarn publish`, `yarn npm publish`, `bun publish` | `gate verify --sha HEAD` |
| `git push origin <tag>` / `refs/tags/<tag>` | `gate verify --sha <tag's commit>` |
| `git push --tags`, `git push --mirror` | refused with an instruction to push one tag at a time |

Recognised prefixes (`env`, `command`, `sudo`, `nohup`, `time`, `exec`), assignments,
`bash -c` / `sh -c`, pipes, `&&`/`||`/`;`, and `git -C <dir>` are followed. `git -C` also decides
which repository is resolved and checked.

Ignored: `git tag -l`, `git tag -d`, `git tag --contains`, `npm publish --dry-run`,
`npm publish --help`, `git push --delete`, deleting a remote tag with `:refs/tags/...`, and every
command without a publish intent.

Refused without running the gate:

- command substitution (`$(...)`, backticks, process substitution) when a publish command is also
  mentioned, because the target cannot be read from the text;
- a publish that runs after `cd` / `pushd` or with `--git-dir` / `--work-tree` / `GIT_DIR`, because the
  guard would resolve the repository it is configured with while the command would publish from
  somewhere else (`git -C <dir>` is followed and checked in that directory);
- `git push --tags` and `--mirror`, because a batch cannot be verified tag by tag;
- an unresolvable tag or release target (for example `gh release create v1` with no local tag and no
  full `--target` SHA);
- a shell call whose input has no string `command`.

### Fail-closed

Every failure path denies:

- the `ratchet` binary is missing or the spawn throws;
- `gate verify` exits non-zero;
- `gate verify` exits 0 but prints no readable JSON envelope, or `ok` is not `true`;
- the 120 s timeout fires;
- the guard itself throws.

A denial is written as an instruction: what was blocked, the exact gate command, why it is
expensive, where to fix it, what to write, and how to verify. The CLI's own four-part failure block
is embedded when the gate ran.

## Not a security boundary

The hook lives in the same process as the agent; the operator controls the process and its config.

On OpenCode v2.5.1 the hook still blocks under `--auto` — an ungated `git tag` was refused with
`--auto` set — but `--auto` skips permission prompts, so permission prompts are not the gate.

These bypass the guard:

- removing the plugin from `opencode.jsonc`, or running the release in a terminal;
- a wrapper the classifier cannot see inside: `make release`, `./scripts/release.sh`,
  `printf 'git tag v1' | bash`, `xargs git tag`;
- the GitHub REST API through a non-release-looking command: `gh api -X POST repos/o/r/releases`,
  `curl -X POST ...`;
- the Code Mode `execute` tool: it runs JavaScript in a restricted runtime and the plugin only
  classifies `shell`/`bash` calls. It has no direct filesystem access, but treat it as outside the
  guard's reach;
- other ecosystems: `cargo publish`, `gem push`, `twine upload`, `docker push`;
- a plugin that fails to load: nothing is registered, so nothing blocks.

Real isolation is a container or CI job without write credentials, where `release-gate` still runs
`ratchet gate verify` before any tag exists.

## Interface

Built against OpenCode v2.5.1 and `@opencode/plugin` 2.5.1:

- `ctx.tool.hook("execute.before", event => ...)`; throwing blocks the call (verified: the tool
  does not run, `metadata.providerCall.executed` is false, and the model receives the error);
- `ctx.command.transform(editor => editor.add(...))`;
- `ctx.session.prompt({ sessionID, text, delivery })` to put CLI output into the session.

The types are declared locally in `src/types.ts`; the plugin has no runtime or build dependency on
`@opencode/plugin`. OpenCode 1.x is not supported.

## Development

```bash
bun test plugins/opencode-ratchet
bunx tsc --noEmit          # from the repository root; tsconfig includes plugins/
```

The tests cover classification, the three refusal/allow/fail-closed paths, the command renderers,
and the hook wiring. An end-to-end check against the real v2.5.1 binary (stub model, fake `ratchet`,
`opencode run --standalone --auto`) is described in the pull request that added this plugin:

| Scenario | Result |
| --- | --- |
| gate red, `git tag v1.0.0`, `--auto` | tool error `Ratchet blocked …`, no tag created |
| gate green, same command | tool ran, tag created |
| fake CLI crashes | tool error, no tag created |
| CLI path missing (`ENOENT`) | tool error, no tag created |
