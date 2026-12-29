import { describe, expect, test } from "bun:test";
import type { ModelSpec, OAuthCredentials, ProviderDefinition } from "@oh-my-pi/pi-ai";
import {
  buildCustomModelOverlay,
  finalizeCustomModel,
} from "@oh-my-pi/pi-coding-agent/config/custom-models";
import {
  buildCodexAlias,
  CODEX_DEVICE_PROVIDER_ID,
  type CodexDeps,
} from "../src/codex.js";
import type { AliasDefinition } from "../src/config.js";

const alias: AliasDefinition = {
  provider: "openai-codex",
  slug: "pro",
  label: "Codex Pro",
  providerId: "openai-codex-pro",
};

/** A row shaped like the host's own Codex discovery output for one model. */
function spec(
  id: string,
  overrides: Record<string, unknown> = {},
): ModelSpec<"openai-codex-responses"> {
  return {
    id,
    name: id,
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 272_000,
    maxTokens: 128_000,
    ...overrides,
  } as unknown as ModelSpec<"openai-codex-responses">;
}

function deps(maxContextWindow?: number): CodexDeps {
  const definition: ProviderDefinition = {
    id: "openai-codex",
    name: "ChatGPT Plus/Pro (Codex Subscription)",
    login: async () => ({
      access: "access-a",
      refresh: "refresh-a",
      expires: Date.now() + 60_000,
      accountId: "acct-a",
    }),
    refreshToken: async (credentials: OAuthCredentials) => ({
      ...credentials,
      access: `${credentials.access}-refreshed`,
    }),
  };
  const deviceDefinition: ProviderDefinition = {
    id: CODEX_DEVICE_PROVIDER_ID,
    name: "ChatGPT Plus/Pro (Codex, headless/device)",
    login: async () => ({
      access: "device-access",
      refresh: "device-refresh",
      expires: Date.now() + 60_000,
      accountId: "device-account",
    }),
  };

  return {
    getProviderDefinition: (providerId) =>
      providerId === CODEX_DEVICE_PROVIDER_ID
        ? deviceDefinition
        : providerId === "openai-codex"
          ? definition
          : undefined,
    fetchCodexModels: async () => ({
      models: [
        spec(
          "gpt-6.3-astra",
          maxContextWindow === undefined ? {} : { maxContextWindow },
        ),
      ],
    }),
    getCodexAccountId: () => "acct-a",
  };
}

async function aliasRows(maxContextWindow?: number) {
  const built = buildCodexAlias(alias, deps(maxContextWindow));
  return built.config.fetchDynamicModels!("token-a");
}

/**
 * The host consumes an extension's live rows by folding each one into a custom
 * model overlay and rebuilding it. Both extended-context modes have to survive
 * that path: an advertised larger window reaches the rebuilt row untouched,
 * and an unadvertised one adds no window of its own.
 */
describe("alias rows through the host's custom-model path", () => {
  test("extended context on: the advertised window reaches the built row", async () => {
    const [row] = await hostRows(922_000);
    expect(row).toBeDefined();
    expect(row!.contextWindow).toBe(272_000);
    expect(row!.maxContextWindow).toBe(922_000);
    expect(row!.maxTokens).toBe(128_000);
  });

  test("extended context off: no window is added", async () => {
    const [row] = await hostRows(undefined);
    expect(row).toBeDefined();
    expect(row!.contextWindow).toBe(272_000);
    expect(row!.maxContextWindow).toBeUndefined();
    expect(row!.maxTokens).toBe(128_000);
  });

  async function hostRows(maxContextWindow: number | undefined) {
    const [definition] = await aliasRows(maxContextWindow);
    expect(definition).toBeDefined();
    const overlay = buildCustomModelOverlay(
      "openai-codex-pro",
      "https://chatgpt.com/backend-api",
      "openai-codex-responses",
      undefined,
      undefined,
      undefined,
      undefined,
      "oauth",
      undefined,
      definition as never,
      undefined,
    );
    expect(overlay).toBeDefined();
    return [
      finalizeCustomModel(overlay!, { useDefaults: true }) as unknown as {
        contextWindow: number | null;
        maxContextWindow?: number;
        maxTokens: number | null;
      },
    ];
  }
});