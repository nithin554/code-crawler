import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.join(__dirname, "..");

function read(file: string): string {
  return fs.readFileSync(path.join(ROOT, file), "utf8");
}

// This checkout may be CRLF while the committed file is LF.
function workflow(file: string): string {
  return read(file).replace(/\r\n/g, "\n");
}

function jobBlock(text: string, job: string): string {
  const start = text.indexOf(`  ${job}:`);
  expect(start).toBeGreaterThan(-1);
  const rest = text.slice(start + job.length + 3);
  const next = rest.search(/\n {2}[a-z][a-z-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next);
}

// Dependabot raises these actions and workflow tags, so a test that restates a
// version blocks its own upgrade. Assert instead that the step exists and that
// every job agrees on one ref.
function actionRefs(text: string, action: string): string[] {
  const pattern = new RegExp(`uses: ${action.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}@(\\S+)`, "g");
  return [...text.matchAll(pattern)].map((match) => match[1] ?? "");
}

interface Author {
  name: string;
  url?: string;
}

interface PluginManifest {
  $schema?: string;
  name: string;
  version?: string;
  displayName?: string;
  description: string;
  author: Author;
  homepage: string;
  repository: string;
  license: string;
  keywords: string[];
}

interface McpServer {
  type?: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

interface McpConfig {
  $schema?: string;
  mcpServers: Record<string, McpServer>;
}

interface Marketplace {
  name: string;
  owner: { name: string };
  plugins: Array<{ name: string; source: string; description: string }>;
}

interface PackageJson {
  name: string;
  description: string;
  license: string;
  homepage: string;
  repository: { url: string };
  files: string[];
  bin: Record<string, string>;
}

const pkg = JSON.parse(read("package.json")) as PackageJson;
const repository = pkg.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");

// The MCP configs pin the published server to a reviewed release. A floating
// `npx -y @nithin554/code-crawler` can run any later release, including a
// compromised one, with the user's permissions; ClawHub's audit flags it.
const PINNED_SERVER = new RegExp(
  `^${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}@\\d+\\.\\d+\\.\\d+$`
);
const agentManifest = JSON.parse(read("plugin.json")) as PluginManifest;
const claudeManifest = JSON.parse(read(".claude-plugin/plugin.json")) as PluginManifest;
const marketplace = JSON.parse(read(".claude-plugin/marketplace.json")) as Marketplace;
const agentMcp = JSON.parse(read("mcp.json")) as McpConfig;
const claudeMcp = JSON.parse(read(".mcp.json")) as McpConfig;

describe("agent plugin manifest", () => {
  it("uses the Agent Plugins 1.0 schema", () => {
    expect(agentManifest.$schema).toBe(
      "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
    );
  });

  it("declares only fields the closed 1.0 schema allows", () => {
    const allowed = new Set([
      "$schema",
      "name",
      "version",
      "description",
      "author",
      "homepage",
      "repository",
      "license",
      "keywords",
      "extensions",
    ]);
    for (const key of Object.keys(agentManifest)) {
      expect(allowed.has(key), `plugin.json has unknown field "${key}"`).toBe(true);
    }
  });

  it("names the plugin after the skill directory", () => {
    expect(agentManifest.name).toBe("code-crawler");
    expect(agentManifest.name).toMatch(/^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/);
    expect(agentManifest.name).not.toMatch(/--|\.\./);
    expect(fs.existsSync(path.join(ROOT, "skills", agentManifest.name, "SKILL.md"))).toBe(true);
  });

  it("reuses package metadata for discovery", () => {
    expect(agentManifest.description).toBe(pkg.description);
    expect(agentManifest.author.name).toBe("nithin554");
    expect(agentManifest.homepage).toBe(pkg.homepage);
    expect(agentManifest.repository).toBe(repository);
    expect(agentManifest.license).toBe(pkg.license);
    expect(agentManifest.keywords.length).toBeGreaterThan(0);
  });
});

describe("plugin MCP configuration", () => {
  it("uses the Agent Plugins MCP schema", () => {
    expect(agentMcp.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/mcp.schema.json");
    expect(Object.keys(agentMcp).sort()).toEqual(["$schema", "mcpServers"]);
  });

  it("launches the published package over stdio", () => {
    const server = agentMcp.mcpServers["code-crawler"];
    expect(server, "mcp.json has no code-crawler server").toBeDefined();
    expect(server.type).toBe("stdio");
    expect(server.command).toBe("npx");
    expect(server.args[0]).toBe("-y");
    expect(server.args[1]).toMatch(PINNED_SERVER);
    expect(server.args[2]).toBe("serve");
  });

  it("pins the server package so npx cannot resolve an unreviewed release", () => {
    for (const config of [agentMcp, claudeMcp]) {
      expect(config.mcpServers["code-crawler"].args[1]).toMatch(PINNED_SERVER);
    }
  });

  it("resolves one database per project instead of pinning a shared file", () => {
    const server = agentMcp.mcpServers["code-crawler"];
    expect(server.env?.CODECRAWLER_PLUGIN).toBe("1");
    expect(server.env?.CODECRAWLER_DB).toBeUndefined();
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts the literal placeholder the client expands
    expect(server.env?.CODECRAWLER_PLUGIN_ROOT).toBe("${PLUGIN_ROOT}");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts the literal placeholder the client expands
    expect(server.env?.CODECRAWLER_PLUGIN_DATA).toBe("${PLUGIN_DATA}");
    const claudeServer = claudeMcp.mcpServers["code-crawler"];
    expect(claudeServer.env?.CODECRAWLER_PLUGIN).toBe("1");
    expect(claudeServer.env?.CODECRAWLER_DB).toBeUndefined();
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts the literal placeholder the client expands
    expect(claudeServer.env?.CODECRAWLER_PLUGIN_ROOT).toBe("${CLAUDE_PLUGIN_ROOT}");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts the literal placeholder the client expands
    expect(claudeServer.env?.CODECRAWLER_PLUGIN_DATA).toBe("${CLAUDE_PLUGIN_DATA}");
  });

  it("gives Claude Code the same command and args", () => {
    const claudeServer = claudeMcp.mcpServers["code-crawler"];
    expect(claudeServer.command).toBe("npx");
    expect(claudeServer.args[0]).toBe("-y");
    expect(claudeServer.args[1]).toMatch(PINNED_SERVER);
    expect(claudeServer.args[2]).toBe("serve");
  });
});

describe("Claude Code manifest and marketplace", () => {
  it("has a matching plugin manifest", () => {
    expect(claudeManifest.name).toBe(agentManifest.name);
    expect(claudeManifest.description).toBe(agentManifest.description);
    expect(claudeManifest.repository).toBe(repository);
    expect(claudeManifest.license).toBe(pkg.license);
  });

  it("lists the plugin at the repository root", () => {
    expect(marketplace.name).toBe(agentManifest.name);
    expect(marketplace.owner.name).toBe("nithin554");
    expect(marketplace.plugins).toHaveLength(1);
    const [entry] = marketplace.plugins;
    expect(entry.name).toBe(agentManifest.name);
    expect(entry.source).toBe("./");
    expect(entry.description).toBe(agentManifest.description);
  });

  it("ships the plugin files in the npm tarball", () => {
    for (const file of ["plugin.json", "mcp.json", ".claude-plugin"]) {
      expect(pkg.files).toContain(file);
    }
  });
});

describe("ClawHub publishing", () => {
  it("carries runtime metadata for the package install", () => {
    const skill = read("skills/code-crawler/SKILL.md");
    expect(skill).toMatch(/^metadata:\r?\n {2}openclaw:/m);
    expect(skill).toContain(`package: "${pkg.name}"`);
    for (const bin of Object.keys(pkg.bin)) {
      expect(skill).toContain(`"${bin}"`);
    }
  });

  // The ClawHub audit flagged every unpinned `npx` in SKILL.md as a
  // supply-chain risk: the registry can serve a different release later, with
  // the reader's permissions. Both the setup utilities and the server are pinned.
  it("pins every npx invocation the skill documents", () => {
    const skill = read("skills/code-crawler/SKILL.md");
    const packages = [...skill.matchAll(/npx[ \t]+(?:--yes[ \t]+|-y[ \t]+)?([^\s`"']+)/g)].map(
      (match) => match[1]
    );

    expect(packages.length).toBeGreaterThan(0);
    for (const name of packages) {
      expect(name, `${name} is not pinned to a release`).toMatch(/@\d+\.\d+\.\d+/);
    }
    expect(skill).toContain(`${pkg.name}@`);
  });

  it("stamps the documented server pin to the published release", () => {
    const publish = jobBlock(workflow(".github/workflows/publish-clawhub.yml"), "publish");
    expect(publish).toContain("skills/code-crawler/SKILL.md");
    expect(publish).toContain("no pinned");
  });

  it("publishes the skill with the ClawHub CLI instead of the reusable workflow", () => {
    const text = workflow(".github/workflows/publish-clawhub.yml");
    expect(text).not.toContain("uses: openclaw/clawhub/");
    expect(text).toContain('npx --yes "clawhub@$CLAWHUB_CLI_VERSION"');
    expect(text).toMatch(/^ {2}CLAWHUB_CLI_VERSION: "\d+\.\d+\.\d+"$/m);
  });

  // The CLI reads its credential from the JSON file named by
  // CLAWHUB_CONFIG_PATH, so each workflow writes the secret there for the
  // length of the job.
  it("passes the token to the publisher that reads it", () => {
    const skill = read(".github/workflows/publish-clawhub.yml");
    expect(skill.match(/^ {10}CLAWHUB_TOKEN: .+$/gm) ?? []).toEqual([
      "          CLAWHUB_TOKEN: ${{ secrets.CLAWHUB_TOKEN }}",
    ]);

    const plugin = workflow(".github/workflows/publish-plugin.yml");
    // Publish and retry both read the secret straight from the environment.
    expect(plugin.match(/^ {10}CLAWHUB_TOKEN: .+$/gm) ?? []).toEqual([
      "          CLAWHUB_TOKEN: ${{ secrets.CLAWHUB_TOKEN }}",
      "          CLAWHUB_TOKEN: ${{ secrets.CLAWHUB_TOKEN }}",
    ]);

    // Forwarding a secret through a job output is silently dropped ("Skip
    // output ... since it may contain secret"), so never do it.
    for (const text of [skill, plugin]) {
      expect(text).not.toContain("needs.guard.outputs");
      expect(text).not.toMatch(/outputs:\s*\n\s+clawhub_token/);
    }
  });

  // Upstream derives the version from whatever the registry calls "latest". A
  // version that exists but is not yet promoted leaves "latest" one behind, so
  // the next auto-bump collides and every merge fails until someone intervenes.
  // Publishing the release tag explicitly removes that failure mode.
  it("derives the skill version from the release tag", () => {
    const text = workflow(".github/workflows/publish-clawhub.yml");
    const prepare = jobBlock(text, "prepare");
    expect(prepare).toContain("TAG: ${{ inputs.tag }}");
    expect(prepare).toContain('VERSION="${TAG#v}"');
    expect(text).toContain('--version "$VERSION"');
  });

  it("treats a version that already exists as published", () => {
    const text = workflow(".github/workflows/publish-clawhub.yml");
    expect(text).toContain("already exists");
    expect(text).toContain("treating it as published.");
  });

  // A floating `v1` ref does not exist upstream, so the CLI is pinned to a full
  // release. Which release is a review decision, so the version is read and
  // checked for shape, never restated.
  it("pins both ClawHub publishers to a CLI release rather than a floating ref", () => {
    for (const file of ["publish-clawhub", "publish-plugin"]) {
      const text = workflow(`.github/workflows/${file}.yml`);
      const cliVersion = text.match(/CLAWHUB_CLI_VERSION: "([^"]+)"/)?.[1];
      expect(cliVersion).toMatch(/^\d+\.\d+\.\d+$/);
      expect(text).toContain('npx --yes "clawhub@$CLAWHUB_CLI_VERSION"');
    }
  });

  it("is wired to the release tag created by the publish workflow", () => {
    const workflow = read(".github/workflows/publish.yml");
    for (const file of ["publish-clawhub", "publish-plugin"]) {
      expect(workflow).toContain(`uses: ./.github/workflows/${file}.yml`);
    }
    expect(workflow).toContain("tag: ${{ needs.create-release.outputs.tag }}");
    expect(workflow).toContain("secrets: inherit");
  });

  // The registry answers a burst of writes with "Too many writes in a short
  // period of time". The skill publish retries in-process; the plugin publish
  // keeps a separate retry job because its first attempt is allowed to fail.
  it("retries a throttled publish instead of failing the release", () => {
    const skill = workflow(".github/workflows/publish-clawhub.yml");
    expect(skill).toContain("for attempt in 1 2 3");
    expect(skill).toContain("sleep ");

    const plugin = workflow(".github/workflows/publish-plugin.yml");
    expect(plugin).toContain("publish-retry:");
    expect(plugin).toMatch(/if: .*!inputs\.dry_run/);
  });

  // A failed first attempt is only fatal when the retry fails too, otherwise a
  // throttle on attempt one would mark an already published release as a failed
  // run. A dry run has no retry behind it, so it must keep failing loudly.
  it("lets a successful retry turn a failed first attempt into a passing run", () => {
    const plugin = workflow(".github/workflows/publish-plugin.yml");
    const publish = jobBlock(plugin, "publish");
    // The job has to stay alive for the retry to be reached at all.
    expect(publish).not.toMatch(/^ {4}continue-on-error:/m);
    expect(publish).toMatch(/^ {6}result: \$\{\{ steps\.publish\.outcome \}\}$/m);

    const step = publish.slice(publish.indexOf("      - name: Publish the bundle"));
    expect(step).toMatch(/^ {8}id: publish$/m);
    expect(step).toMatch(/^ {8}continue-on-error: \$\{\{ !inputs\.dry_run \}\}$/m);

    const retry = jobBlock(plugin, "publish-retry");
    expect(retry).toMatch(
      /^ {4}if: needs\.publish\.outputs\.result == 'failure' && !inputs\.dry_run$/m
    );
    // A failed retry is the last word, so it must not be tolerated as well.
    expect(retry).not.toMatch(/^ {4}continue-on-error:/m);
    expect(retry).not.toMatch(/^ {8}continue-on-error:/m);
  });

  // Nothing but `main` may write to the registries. The skill publish job
  // declares the environment itself, which is what enforces the branch policy;
  // the plugin jobs do the same, behind a guard that keeps their credentials
  // scoped.
  it("restricts both publishes to main through the publish environment", () => {
    const skill = workflow(".github/workflows/publish-clawhub.yml");
    expect(jobBlock(skill, "publish")).toContain("environment: clawhub-publish");

    const plugin = workflow(".github/workflows/publish-plugin.yml");
    for (const job of ["publish", "publish-retry"]) {
      const block = jobBlock(plugin, job);
      expect(block).toContain("environment: clawhub-publish");
      expect(block).toMatch(/^ {6}- guard$/m);
    }
  });

  // `mcp.json` ships in the npm tarball, and the server version it pins has to
  // be the release the tarball carries rather than a stale hand-edited value.
  it("pins the shipped npm MCP config to the release", () => {
    const publish = jobBlock(workflow(".github/workflows/publish.yml"), "build-and-publish");
    expect(publish).toContain('const file = "mcp.json"');
    expect(publish).toContain("@nithin554/code-crawler@$VERSION");
  });

  // A reusable workflow can only narrow the GITHUB_TOKEN permissions of the job
  // that calls it, never widen them, so every grant the nested jobs request must
  // also exist on the caller. Missing one does not fail at publish time: GitHub
  // rejects the whole workflow as invalid and the run dies with a
  // `startup_failure` before a single job starts.
  it("grants the called publish jobs every permission they request", () => {
    const caller = workflow(".github/workflows/publish.yml");

    for (const [job, file] of [
      ["publish-clawhub", "publish-clawhub"],
      ["publish-clawhub-plugin", "publish-plugin"],
    ]) {
      const called = workflow(`.github/workflows/${file}.yml`);
      const calledJobs = called.slice(called.indexOf("\njobs:\n"));
      const requested = [...calledJobs.matchAll(/^ {6}([\w-]+): (read|write)$/gm)].map(
        (match) => `${match[1]}: ${match[2]}`
      );

      expect(requested).toContain("contents: read");

      const callerGrants = jobBlock(caller, job);
      for (const grant of new Set(requested)) {
        expect(callerGrants).toContain(grant);
      }
    }

    // Both publishes authenticate with the stored token, so neither mints an
    // OIDC token it would never use.
    for (const file of ["publish-clawhub", "publish-plugin"]) {
      const text = workflow(`.github/workflows/${file}.yml`);
      expect(text.slice(text.indexOf("\njobs:\n"))).not.toContain("id-token: write");
    }

    // The plugin job downloads the tarball its pack job uploaded.
    expect(jobBlock(caller, "publish-clawhub-plugin")).toContain("actions: read");
  });
});

describe("ClawHub plugin bundle", () => {
  const bundle = "plugins/code-crawler";
  const bundleManifest = JSON.parse(read(`${bundle}/.claude-plugin/plugin.json`)) as PluginManifest;
  const bundleMcp = JSON.parse(read(`${bundle}/.mcp.json`)) as McpConfig;

  it("declares exactly one bundle marker so the family is unambiguous", () => {
    const markers = [".codex-plugin", ".claude-plugin", ".cursor-plugin"].filter((dir) =>
      fs.existsSync(path.join(ROOT, bundle, dir, "plugin.json"))
    );
    expect(markers).toEqual([".claude-plugin"]);
  });

  // ClawHub names a bundle after its directory, so the folder fixes the slug.
  it("is named after the directory ClawHub publishes it as", () => {
    expect(path.basename(bundle)).toBe(claudeManifest.name);
    expect(bundleManifest.name).toBe(claudeManifest.name);
  });

  // The bundle carries no server code; it resolves the published package.
  it("mirrors the root manifests instead of drifting from them", () => {
    expect(bundleManifest).toEqual(claudeManifest);
    expect(bundleMcp).toEqual(claudeMcp);
    expect(bundleMcp.mcpServers["code-crawler"].args).toEqual(
      claudeMcp.mcpServers["code-crawler"].args
    );
    expect(bundleMcp.mcpServers["code-crawler"].args[1]).toMatch(PINNED_SERVER);
  });

  // A `version` in the manifest would have to be bumped by hand and would
  // still be overridden, because the publish workflow passes the release
  // version. The package.json below is packaging metadata instead.
  it("pins no version in the plugin manifests", () => {
    expect(claudeManifest.version).toBeUndefined();
    expect(bundleManifest.version).toBeUndefined();
  });

  // ClawHub reports "package metadata is missing" for a bundle with no
  // package.json, and cannot build a ClawPack tarball without a version.
  it("carries a package manifest so ClawHub can inspect and pack it", () => {
    const bundlePkg = JSON.parse(read(`${bundle}/package.json`)) as {
      name: string;
      version: string;
      files: string[];
    };

    expect(bundlePkg.name).toBe(claudeManifest.name);
    // The release version is stamped by CI, so the committed value is a
    // placeholder that never ships.
    expect(bundlePkg.version).toBe("0.0.0");
    // npm pack drops dot entries unless they are listed explicitly.
    for (const file of [".claude-plugin", ".mcp.json"]) {
      expect(bundlePkg.files).toContain(file);
    }
  });

  // A `version` bumped by hand would drift from the release it ships with, and
  // ClawHub rejects a tarball whose version disagrees with the published one.
  it("stamps the release version into the bundle before packing it", () => {
    const text = workflow(".github/workflows/publish-plugin.yml");
    const pack = jobBlock(text, "pack");

    expect(pack).toContain("VERSION: ${{ needs.prepare.outputs.version }}");
    expect(pack).toContain("pkg.version = version;");
    // The bundle's server pin has to name the same release it ships with.
    expect(pack).toContain("plugins/code-crawler/.mcp.json");
    expect(pack).toContain("npm pack ./plugins/code-crawler");
  });

  // The publish job does not check the repository out, so the stamped file only
  // reaches ClawHub through the tarball `pack` uploaded.
  it("publishes the packed tarball instead of the working tree", () => {
    const text = workflow(".github/workflows/publish-plugin.yml");

    for (const job of ["publish", "publish-retry"]) {
      const block = jobBlock(text, job);
      expect(actionRefs(block, "actions/download-artifact")).toHaveLength(1);
      expect(block).toContain("name: clawhub-plugin-package");
      // A relative `dist/x.tgz` is parsed as a GitHub `owner/repo` shorthand, so
      // the CLI has to be handed an absolute path.
      expect(block).toContain('find "$PWD/dist" -maxdepth 1');
      expect(block).toContain('package publish "${tarballs[0]}"');
      expect(block).toContain('--source-commit "$COMMIT"');
    }
  });

  // Upstream inspects the bundle with `bun ... package validate`, which the CLI
  // refuses: "Plugin validation requires Node.js 22.13+ (22.x) or 24+". A
  // ClawPack always contains package/package.json, so that step always runs and
  // always fails, which is why the CLI is invoked here instead.
  it("runs the ClawHub CLI on Node rather than Bun", () => {
    const text = workflow(".github/workflows/publish-plugin.yml");

    expect(text).not.toContain("uses: openclaw/clawhub/");
    for (const job of ["publish", "publish-retry"]) {
      const block = jobBlock(text, job);
      expect(actionRefs(block, "actions/setup-node")).toHaveLength(1);
      // The requirement is a floor ("22.13+ (22.x) or 24+"), so assert the floor
      // rather than the literal major a later bump would have to re-edit here.
      const nodeMajor = Number(/node-version:\s*(\d+)/.exec(block)?.[1]);
      expect(nodeMajor).toBeGreaterThanOrEqual(22);
      // `bundle-plugin` and `bun` share a prefix, so match the command.
      expect(block).not.toMatch(/(^|\s)bun\s/m);
    }
    // Retrying a publish must not silently change the Node major version.
    expect(new Set(actionRefs(text, "actions/setup-node")).size).toBe(1);
  });
});

describe("agent skill security scanning", () => {
  // The PyPI distribution of `skillspector` is an unofficial redistribution
  // flagged as malicious (GHSA-pjqr-2qfv-2m5c). CI must build NVIDIA's source
  // at an immutable commit and must never install the registry package.
  it("installs the scanner from the pinned NVIDIA source, not PyPI", () => {
    const scan = jobBlock(workflow(".github/workflows/skill-scan.yml"), "skillspector");

    expect(scan).toContain("repository: NVIDIA/SkillSpector");
    expect(scan).toMatch(/^ {10}ref: [0-9a-f]{40}$/m);
    expect(scan).toContain("path: .skillspector-source");
    expect(scan).toContain("direct_url.json");
    expect(scan).not.toContain("requirements.txt");
    expect(scan).not.toMatch(/pip install[^\n]*\bskillspector(?![-.\w])/);
    expect(workflow(".github/dependabot.yml")).not.toContain('package-ecosystem: "pip"');
  });

  // Static analysis is deterministic and needs no provider credentials. The
  // pre-fix 0.1.89 skill scores MEDIUM with six static findings, so this gate
  // catches the classes ClawHub's audit flagged.
  it("scans the published skills and fails on any finding", () => {
    const scan = jobBlock(workflow(".github/workflows/skill-scan.yml"), "skillspector");

    expect(scan).toContain("skillspector scan skills");
    expect(scan).toContain("--recursive");
    expect(scan).toContain("--no-llm");
    expect(scan).toContain("--fail-on-findings");
    expect(scan).toContain("--fail-on-incomplete");
    // SkillSpector emits several runs with one tool driver; code scanning
    // rejects them unless each has its own automation id.
    expect(scan).toContain("automationDetails");
  });

  it("runs on every pull request and gates the release", () => {
    const pr = workflow(".github/workflows/pull-request.yml");
    expect(pr).toContain("uses: ./.github/workflows/skill-scan.yml");
    expect(jobBlock(pr, "skill-scan")).toContain("security-events: write");

    const publish = workflow(".github/workflows/publish.yml");
    expect(publish).toContain("uses: ./.github/workflows/skill-scan.yml");
    expect(jobBlock(publish, "skill-scan")).toContain("security-events: write");
    for (const job of ["build-and-publish", "publish-clawhub", "publish-clawhub-plugin"]) {
      expect(jobBlock(publish, job)).toMatch(/^ {6}- skill-scan$/m);
    }
  });
});

// A test that restates a dependency version blocks that dependency's own
// upgrade: the bump lands, the pinned assertion fails, and the Dependabot PR
// stalls for a reason unrelated to the change. Assert the property instead --
// that the ref exists, is a release tag, and is consistent across jobs -- and
// let the version float.
describe("tests do not pin dependency versions", () => {
  // Matches an inline action reference carrying a release tag. This pattern is
  // deliberately spelled so it does not match the line it is declared on.
  const PINNED_REF = /uses:[ \t]+\S+@v\d/g;

  it("no test hardcodes an action or workflow ref version", () => {
    const tests = path.join(ROOT, "tests");
    const offences = fs
      .readdirSync(tests)
      .filter((file) => file.endsWith(".test.ts"))
      .flatMap((file) =>
        [...fs.readFileSync(path.join(tests, file), "utf8").matchAll(PINNED_REF)].map(
          (match) => `${file}: ${match[0]}`
        )
      );

    expect(
      offences,
      "Read the ref out of the workflow and assert its shape, as actionRefs() does, so the upgrade is not blocked."
    ).toEqual([]);
  });

  it("finds workflow refs through a helper rather than by restating them", () => {
    const text = workflow(".github/workflows/publish-plugin.yml");
    const refs = actionRefs(text, "actions/setup-node");

    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(ref).toMatch(/^v\d+(\.\d+){0,2}$/);
  });
});
