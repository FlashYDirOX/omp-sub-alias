import { describe, expect, test } from "bun:test";
import type { Api, Model, ModelSpec, OAuthCredentials, ProviderDefinition } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { setRuntimeProviderRule } from "@oh-my-pi/pi-catalog/compat/cascade";
import {
  resolveImageCountBudget,
  resolveInlineImageByteBudget,
} from "@oh-my-pi/pi-catalog/compat/request-size";
import { reachesBudgetedHost } from "@oh-my-pi/pi-ai/providers/anthropic-state";
import {
  buildCustomModelOverlay,
  finalizeCustomModel,
} from "@oh-my-pi/pi-coding-agent/config/custom-models";
import { buildCodexAlias, CODEX_DEVICE_PROVIDER_ID, type CodexDeps } from "../src/codex.js";
import type { AliasDefinition } from "../src/config.js";

const alias: AliasDefinition = {
  provider: "openai-codex",
  slug: "pro",
  label: "Codex Pro",
  providerId: "openai-codex-pro",
};

const OFFICIAL = "https://chatgpt.com/backend-api";
const PROXY = "https://codex-proxy.example/backend-api";

/** A row shaped like the host's own Codex discovery output for one model. */
function spec(id: string, baseUrl: string): ModelSpec<"openai-codex-responses"> {
  return {
    id,
    name: id,
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl,
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 272_000,
    maxTokens: 128_000,
  } as unknown as ModelSpec<"openai-codex-responses">;
}

function deps(id: string): CodexDeps {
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
    fetchCodexModels: async () => ({ models: [spec(id, OFFICIAL)] }),
    getCodexAccountId: () => "acct-a",
  };
}

/** What the report measures: does the request reach a budgeted host, and what may it carry? */
function budgets(model: Model<Api>) {
  const budgetedHost = reachesBudgetedHost(model);
  return [
    budgetedHost,
    resolveImageCountBudget(model, budgetedHost),
    resolveInlineImageByteBudget(model, budgetedHost),
  ] as const;
}

function nativeModel(id: string, baseUrl: string): Model<Api> {
  return buildModel(spec(id, baseUrl) as ModelSpec<Api>);
}

/**
 * The alias provider registers the budgets the host's own rules assign to the
 * native provider — the registration the host performs from the extension's
 * `optionalRules` — then rebuilds each row at the `baseUrl` it serves.
 */
async function aliasModel(id: string, baseUrl: string): Promise<Model<Api>> {
  const built = buildCodexAlias(alias, deps(id));
  setRuntimeProviderRule(alias.providerId, built.config.optionalRules);
  const [definition] = await built.config.fetchDynamicModels!("token-a");
  expect(definition).toBeDefined();
  const overlay = buildCustomModelOverlay(
    alias.providerId,
    baseUrl,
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
  return finalizeCustomModel(overlay!, { useDefaults: true }) as unknown as Model<Api>;
}

/**
 * A Codex alias is its own provider id, so the host's rules for the native
 * provider reach none of its rows. What the alias reports has to match what the
 * native model reports at the same endpoint on both sides of the official
 * endpoint: the official deployment keeps its larger official budget, a proxy
 * keeps the generic one.
 */
describe("alias image budgets against native behavior", () => {
  for (const [name, baseUrl, official] of [
    ["official endpoint", OFFICIAL, true],
    ["proxy endpoint", PROXY, false],
  ] as const) {
    test(`${name}: the alias row matches the native model`, async () => {
      const native = budgets(nativeModel("gpt-6.3-astra", baseUrl));
      const aliased = budgets(await aliasModel("gpt-6.3-astra", baseUrl));
      expect(native[0]).toBe(official);
      expect(aliased).toEqual(native);
    });
  }

  test("the row keeps the rest of the host's resolved compat", async () => {
    const built = buildCodexAlias(alias, deps("gpt-6.3-astra"));
    const [definition] = await built.config.fetchDynamicModels!("token-a");
    const native = nativeModel("gpt-6.3-astra", OFFICIAL);
    const copied = { ...(definition?.compat as Record<string, unknown> | undefined) };
    expect("officialEndpoint" in copied).toBe(false);
    for (const [field, value] of Object.entries(native.compat as Record<string, unknown>)) {
      if (field === "officialEndpoint") continue;
      expect(copied[field]).toEqual(value);
    }
    expect(Object.keys(copied).length).toBeGreaterThan(0);
  });
});