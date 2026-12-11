import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfigFromFile } from "../src/file-loader.js";

describe("webSearch config parsing", () => {
  let root: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function loadWith(yamlText: string) {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "mcode-websearch-config-"));
    const file = path.join(root, "config.yaml");
    fs.writeFileSync(file, yamlText, { mode: 0o600 });
    vi.stubEnv("MINIMAX_DATA_DIR", root);
    return loadConfigFromFile(file, { dataDir: root });
  }

  it("keeps provider minimax as an explicit opt-in selection", () => {
    const config = loadWith("webSearch:\n  provider: minimax\n");
    expect(config.webSearch.provider).toBe("minimax");
  });

  it("keeps the local providers", () => {
    const config = loadWith(
      "webSearch:\n  provider: searxng\n  searxngUrl: http://localhost:8888\n",
    );
    expect(config.webSearch.provider).toBe("searxng");
    expect(config.webSearch.searxngUrl).toBe("http://localhost:8888");
  });

  it("drops an unknown provider instead of guessing", () => {
    const config = loadWith("webSearch:\n  provider: bogus\n");
    expect(config.webSearch.provider).toBeUndefined();
  });
});
