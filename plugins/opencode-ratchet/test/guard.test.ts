import { describe, expect, test } from "bun:test";
import { classifyShell, guardShellCommand } from "../src/guard";
import type { Runner } from "../src/runner";
import { fakeRunner, greenEnvelope, redEnvelope, SHA } from "./fake";

const HEAD_CWD = "/repo";

function deps(runner: Runner) {
  return { runner, cwd: HEAD_CWD, timeoutMs: 5_000 };
}

describe("classifyShell", () => {
  test("reads tag creation, release creation, and package publishes", () => {
    const tag = classifyShell("git tag v1.2.3");
    expect(tag).toHaveLength(1);
    expect(tag[0]).toMatchObject({ kind: "tag-create", tag: "v1.2.3", ref: null });

    const release = classifyShell("gh release create v1.2.3 --target " + SHA);
    expect(release[0]).toMatchObject({ kind: "release-create", tag: "v1.2.3", target: SHA });

    const npm = classifyShell("npm publish --access public");
    expect(npm[0]).toMatchObject({ kind: "package-publish", tool: "npm" });

    expect(classifyShell("bun publish")[0]).toMatchObject({ kind: "package-publish", tool: "bun" });
  });

  test("handles annotated tags and option order", () => {
    expect(classifyShell("git tag -a v1.0.0 -m 'release' HEAD~1")[0]).toMatchObject({
      kind: "tag-create",
      tag: "v1.0.0",
      ref: "HEAD~1",
    });
    expect(classifyShell("git tag -m 'release' v1.0.0")[0]).toMatchObject({ kind: "tag-create", tag: "v1.0.0" });
  });

  test("keeps git -C as the intent cwd", () => {
    expect(classifyShell("git -C /other tag v1.0.0")[0]).toMatchObject({ kind: "tag-create", cwd: "/other" });
  });

  test("sees through pipes, lists, and bash -c", () => {
    expect(classifyShell("echo hi | git tag v1.0.0")[0]).toMatchObject({ kind: "tag-create", tag: "v1.0.0" });
    expect(classifyShell("bash -c 'git tag v1.0.0'")[0]).toMatchObject({ kind: "tag-create", tag: "v1.0.0" });
    expect(classifyShell("bash -lc \"npm publish\"")[0]).toMatchObject({ kind: "package-publish" });
  });

  test("ignores reads, deletes, dry runs, and non-publish commands", () => {
    expect(classifyShell("git tag -l")).toEqual([]);
    expect(classifyShell("git tag -d v1.0.0")).toEqual([]);
    expect(classifyShell("npm publish --dry-run")).toEqual([]);
    expect(classifyShell("git status")).toEqual([]);
    expect(classifyShell("echo 'git tag v1.0.0'")).toEqual([]);
  });

  test("flags dynamic publish commands", () => {
    const intents = classifyShell("git tag v1.0.0 $(git rev-parse HEAD)");
    expect(intents[0]).toMatchObject({ kind: "dynamic" });

    const cd = classifyShell("cd /other && git tag v1.0.0");
    expect(cd[0]).toMatchObject({ kind: "cwd-change" });
    expect(classifyShell("git --git-dir=/other/.git tag v1.0.0")[0]).toMatchObject({ kind: "cwd-change" });
    expect(classifyShell("GIT_DIR=/other/.git git tag v1.0.0")[0]).toMatchObject({ kind: "cwd-change" });
  });

  test("recognises tag pushes and keeps bare refs for runtime resolution", () => {
    expect(classifyShell("git push --tags")[0]).toMatchObject({ kind: "tag-push", all: true });
    expect(classifyShell("git push --mirror")[0]).toMatchObject({ kind: "tag-push", all: true });
    expect(classifyShell("git push origin refs/tags/v1.0.0")[0]).toMatchObject({ kind: "tag-push", tag: "v1.0.0", explicit: true });
    expect(classifyShell("git push origin v1.0.0")[0]).toMatchObject({ kind: "tag-push", tag: "v1.0.0", explicit: false });
    expect(classifyShell("git push origin main")[0]).toMatchObject({ kind: "tag-push", tag: "main", explicit: false });
  });
});

describe("guardShellCommand", () => {
  test("denies a tag whose exact SHA has no green run", async () => {
    const { runner, calls } = fakeRunner({
      cli: () => ({ code: 4, stdout: JSON.stringify(redEnvelope()), stderr: "" }),
    });
    const decision = await guardShellCommand("git tag v1.0.0", deps(runner));
    expect(decision.ok).toBe(false);
    expect(decision.message).toContain("Ratchet blocked");
    expect(decision.message).toContain("Why it is expensive:");
    expect(decision.message).toContain("What to write:");
    expect(decision.message).toContain(`ratchet gate verify --sha ${SHA} --tag v1.0.0`);
    expect(calls.cli[0]?.args).toEqual(["gate", "verify", "--sha", SHA, "--tag", "v1.0.0", "--json"]);
  });

  test("allows a tag whose exact SHA passed the gate", async () => {
    const { runner, calls } = fakeRunner({});
    const decision = await guardShellCommand("git tag v1.0.0", deps(runner));
    expect(decision.ok).toBe(true);
    expect(calls.git[0]?.args).toEqual(["rev-parse", "--verify", "HEAD^{commit}"]);
    expect(calls.cli).toHaveLength(1);
  });

  test("denies when the gate runner throws instead of allowing", async () => {
    const { runner } = fakeRunner({
      cli: () => {
        throw new Error("spawn ratchet ENOENT");
      },
    });
    const decision = await guardShellCommand("git tag v1.0.0", deps(runner));
    expect(decision.ok).toBe(false);
    expect(decision.message).toContain("could not run the Ratchet CLI");
    expect(decision.message).toContain("spawn ratchet ENOENT");
  });

  test("denies when the gate process reports a spawn failure", async () => {
    const { runner } = fakeRunner({
      cli: () => ({ code: -1, stdout: "", stderr: "", failure: "ENOENT" }),
    });
    const decision = await guardShellCommand("npm publish", deps(runner));
    expect(decision.ok).toBe(false);
    expect(decision.message).toContain("could not run the Ratchet CLI");
  });

  test("denies unreadable JSON instead of treating exit 0 as green", async () => {
    const { runner } = fakeRunner({ cli: () => ({ code: 0, stdout: "not json", stderr: "" }) });
    const decision = await guardShellCommand("npm publish", deps(runner));
    expect(decision.ok).toBe(false);
    expect(decision.message).toContain("without a readable JSON envelope");
  });

  test("denies exit 0 with ok=false", async () => {
    const { runner } = fakeRunner({
      cli: () => ({ code: 0, stdout: JSON.stringify(redEnvelope()), stderr: "" }),
    });
    const decision = await guardShellCommand("npm publish", deps(runner));
    expect(decision.ok).toBe(false);
  });

  test("denies a release whose target cannot be resolved exactly", async () => {
    const { runner, calls } = fakeRunner({
      git: (args) => {
        if (args[2]?.startsWith("refs/tags/")) return { code: 128, stdout: "", stderr: "unknown revision" };
        return { code: 0, stdout: `${SHA}\n`, stderr: "" };
      },
    });
    const decision = await guardShellCommand("gh release create v9.9.9", deps(runner));
    expect(decision.ok).toBe(false);
    expect(decision.message).toContain("no full 40-character --target");
    expect(calls.cli).toHaveLength(0);
  });

  test("checks the tag name when a release would create it", async () => {
    const { runner, calls } = fakeRunner({
      git: (args) => {
        if (args[2]?.startsWith("refs/tags/")) return { code: 128, stdout: "", stderr: "unknown revision" };
        return { code: 0, stdout: `${SHA}\n`, stderr: "" };
      },
    });
    const decision = await guardShellCommand(`gh release create v9.9.9 --target ${SHA}`, deps(runner));
    expect(decision.ok).toBe(true);
    expect(calls.cli[0]?.args).toEqual(["gate", "verify", "--sha", SHA, "--tag", "v9.9.9", "--json"]);
  });

  test("uses -C and the tag ref when resolving a tag push", async () => {
    const { runner, calls } = fakeRunner({});
    const decision = await guardShellCommand("git -C /other push origin refs/tags/v1.0.0", deps(runner));
    expect(decision.ok).toBe(true);
    expect(calls.git[0]?.options?.cwd).toBe("/other");
    expect(calls.cli[0]?.options?.cwd).toBe("/other");
  });

  test("refuses a batch tag push", async () => {
    const { runner, calls } = fakeRunner({});
    const decision = await guardShellCommand("git push --tags", deps(runner));
    expect(decision.ok).toBe(false);
    expect(decision.message).toContain("batch push");
    expect(calls.cli).toHaveLength(0);
  });

  test("refuses a publish after cd instead of checking the wrong repo", async () => {
    const { runner, calls } = fakeRunner({});
    const decision = await guardShellCommand("cd /other && git tag v1.0.0", deps(runner));
    expect(decision.ok).toBe(false);
    expect(decision.message).toContain("changes repositories or directories");
    expect(calls.cli).toHaveLength(0);
  });

  test("does not touch the gate for unrelated commands", async () => {
    const { runner, calls } = fakeRunner({});
    const decision = await guardShellCommand("git status && npm test", deps(runner));
    expect(decision.ok).toBe(true);
    expect(calls.cli).toHaveLength(0);
    expect(calls.git).toHaveLength(0);
  });
});
