import type {
  Api,
  Model,
  ModelSpec,
  OAuthCredentials,
  ProviderDefinition,
  UsageFetchParams,
  UsageProvider,
  UsageReport,
} from "@oh-my-pi/pi-ai";
import { openaiCodexUsageProvider } from "@oh-my-pi/pi-ai/usage/openai-codex";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { resolveMaxContextWindow } from "@oh-my-pi/pi-catalog/compat/context-window";
import type {
  ProviderConfig,
  ProviderModelConfig,
} from "@oh-my-pi/pi-coding-agent";
import type { AliasDefinition } from "./config.js";
import { nativeImageBudgetRules } from "./image-budgets.js";

export const CODEX_PROVIDER_ID = "openai-codex";
export const CODEX_DEVICE_PROVIDER_ID = "openai-codex-device";
export const CODEX_API = "openai-codex-responses" as Api;
export const CODEX_BASE_URL = "https://chatgpt.com/backend-api";

type CodexModelSpec = ModelSpec<"openai-codex-responses">;

export interface CodexDiscoveryResult {
  models: CodexModelSpec[];
  rejectedStatus?: 401 | 402 | 403;
}

export interface CodexDeps {
  getProviderDefinition(providerId: string): ProviderDefinition | undefined;
  fetchCodexModels(options: {
    accessToken: string;
    accountId?: string;
    baseUrl?: string;
    paths?: readonly string[];
  }): Promise<CodexDiscoveryResult | null>;
  getCodexAccountId(accessToken: string): string | undefined;
}

export interface CodexDeviceAliasBuild {
  providerId: string;
  config: ProviderConfig;
}

export interface CodexAliasBuild {
  config: ProviderConfig;
  device?: CodexDeviceAliasBuild;
}

type ExtensionOAuthConfig = NonNullable<ProviderConfig["oauth"]> & {
  storeCredentialsAs?: string;
};

/**
 * Build an alias provider that lets OMP load its own model roster.
 *
 * No static `models` are supplied: OMP calls `fetchDynamicModels` through its
 * normal runtime-provider discovery and cache. Discovery and model metadata
 * both come from the host's `@oh-my-pi/pi-catalog` modules, so the alias can
 * only expose rows the host itself understands.
 */
export function buildCodexAlias(
  alias: AliasDefinition,
  deps: CodexDeps,
): CodexAliasBuild {
  if (alias.provider !== CODEX_PROVIDER_ID) {
    throw new Error(`unsupported provider: ${alias.provider}`);
  }

  const definition = deps.getProviderDefinition(CODEX_PROVIDER_ID);
  if (!definition?.login) {
    throw new Error("OMP exposes no openai-codex OAuth login flow");
  }
  const deviceDefinition = deps.getProviderDefinition(CODEX_DEVICE_PROVIDER_ID);

  const oauth: ExtensionOAuthConfig = {
    name: `${definition.name} — ${alias.label}`,
    login: (callbacks) => definition.login!(callbacks),
    ...(definition.refreshToken
      ? {
          refreshToken: (
            credentials: OAuthCredentials,
            signal?: AbortSignal,
          ) => definition.refreshToken!(credentials, signal),
        }
      : {}),
    ...(definition.getApiKey
      ? {
          getApiKey: (credentials: OAuthCredentials) =>
            definition.getApiKey!(credentials),
        }
      : {
          getApiKey: (credentials: OAuthCredentials) => credentials.access,
        }),
  };

  const device =
    deviceDefinition?.login
      ? buildCodexDeviceAlias(alias, deviceDefinition)
      : undefined;

  const imageBudgetRules = nativeImageBudgetRules(alias.provider, CODEX_API);

  return {
    config: {
      baseUrl: CODEX_BASE_URL,
      api: CODEX_API,
      usage: buildCodexUsageAlias(alias),
      oauth,
      // The alias provider id matches none of the native provider's rules, so
      // its rows would otherwise resolve no image budget. Register the budgets
      // the installed host's own rules assign to that provider, read here rather
      // than restated. `optionalRules` skips a directive an older host does not
      // know instead of failing the registration.
      ...(Object.keys(imageBudgetRules).length > 0
        ? { optionalRules: imageBudgetRules }
        : {}),
      fetchDynamicModels: async (apiKey) => {
        if (!apiKey) {
          throw new Error(
            "Codex alias discovery has no authenticated credential",
          );
        }

        const accountId = deps.getCodexAccountId(apiKey);
        const result = await deps.fetchCodexModels({
          accessToken: apiKey,
          ...(accountId ? { accountId } : {}),
          baseUrl: CODEX_BASE_URL,
          paths: ["/codex/models"],
        });
        if (!result) {
          throw new Error("Codex alias model discovery is unavailable");
        }
        if (result.rejectedStatus !== undefined) {
          throw new Error(
            `Codex alias model discovery was rejected (status ${result.rejectedStatus})`,
          );
        }

        return result.models.flatMap((modelSpec) => {
          const fullModel = buildModel(modelSpec) as Model<Api>;
          if (
            fullModel.api !== CODEX_API ||
            fullModel.contextWindow === null ||
            fullModel.maxTokens === null
          ) {
            return [];
          }
          return [toProviderModelConfig(fullModel, alias.label)];
        });
      },
    },
    ...(device ? { device } : {}),
  };
}

export function buildCodexUsageAlias(alias: AliasDefinition): UsageProvider {
  const translateReport = (report: UsageReport): UsageReport => ({
    ...report,
    provider: alias.providerId,
    limits: report.limits.map((limit) => ({
      ...limit,
      id: rewriteCodexProviderValue(limit.id, alias.providerId),
      scope: {
        ...limit.scope,
        provider: alias.providerId,
        ...(limit.scope.sharedGroup
          ? {
              sharedGroup: rewriteCodexProviderValue(
                limit.scope.sharedGroup,
                alias.providerId,
              ),
            }
          : {}),
      },
    })),
  });

  const stockParams = (params: UsageFetchParams): UsageFetchParams => ({
    ...params,
    provider: CODEX_PROVIDER_ID,
  });

  return {
    id: alias.providerId,
    ...(openaiCodexUsageProvider.cacheVersion !== undefined
      ? { cacheVersion: openaiCodexUsageProvider.cacheVersion }
      : {}),
    supports: (params) =>
      params.provider === alias.providerId &&
      (openaiCodexUsageProvider.supports?.(stockParams(params)) ??
        params.credential.type === "oauth"),
    fetchUsage: async (params, ctx) => {
      if (params.provider !== alias.providerId) return null;
      const report = await openaiCodexUsageProvider.fetchUsage(
        stockParams(params),
        ctx,
      );
      return report ? translateReport(report) : null;
    },
    ...(openaiCodexUsageProvider.parseRateLimitHeaders
      ? {
          parseRateLimitHeaders: (
            headers: Record<string, string>,
            now?: number,
            context?: { responseStatus?: number },
          ) => {
            const report = openaiCodexUsageProvider.parseRateLimitHeaders!(
              headers,
              now,
              context,
            );
            return report ? translateReport(report) : null;
          },
        }
      : {}),
    ...(openaiCodexUsageProvider.validatesCredentials !== undefined
      ? {
          validatesCredentials:
            openaiCodexUsageProvider.validatesCredentials,
        }
      : {}),
    ...(openaiCodexUsageProvider.retainLastGoodOnFailure !== undefined
      ? {
          retainLastGoodOnFailure:
            openaiCodexUsageProvider.retainLastGoodOnFailure,
        }
      : {}),
    ...(openaiCodexUsageProvider.failureBackoffMs !== undefined
      ? {
          failureBackoffMs: openaiCodexUsageProvider.failureBackoffMs,
        }
      : {}),
  };
}

export function buildCodexDeviceAlias(
  alias: AliasDefinition,
  definition: ProviderDefinition,
): CodexDeviceAliasBuild {
  if (!definition.login) {
    throw new Error("OMP exposes no openai-codex device OAuth login flow");
  }

  const providerId = `${alias.providerId}-device`;
  const oauth: ExtensionOAuthConfig = {
    name: `${definition.name} — ${alias.label}`,
    login: (callbacks) => definition.login!(callbacks),
    ...(definition.refreshToken
      ? {
          refreshToken: (
            credentials: OAuthCredentials,
            signal?: AbortSignal,
          ) => definition.refreshToken!(credentials, signal),
        }
      : {}),
    ...(definition.getApiKey
      ? {
          getApiKey: (credentials: OAuthCredentials) =>
            definition.getApiKey!(credentials),
        }
      : {
          getApiKey: (credentials: OAuthCredentials) => credentials.access,
        }),
    storeCredentialsAs: alias.providerId,
  };

  return { providerId, config: { oauth } };
}

export function toProviderModelConfig(
  model: Model<Api>,
  label: string,
): ProviderModelConfig {
  if (model.contextWindow === null || model.maxTokens === null) {
    throw new Error(
      `Codex model ${model.id} is missing concrete context/output limits`,
    );
  }
  const maxContextWindow = extendedContextWindow(model);

  return {
    id: model.id,
    name: `${model.name} (${label})`,
    api: model.api,
    ...(model.kind ? { kind: model.kind } : {}),
    reasoning: model.reasoning,
    ...(model.thinking ? { thinking: cloneValue(model.thinking) } : {}),
    input: [...model.input],
    cost: {
      input: model.cost.input,
      output: model.cost.output,
      cacheRead: model.cost.cacheRead,
      cacheWrite: model.cost.cacheWrite,
    },
    ...(model.premiumMultiplier !== undefined
      ? { premiumMultiplier: model.premiumMultiplier }
      : {}),
    contextWindow: model.contextWindow,
    ...(maxContextWindow !== undefined
      ? { maxContextWindow }
      : {}),
    maxTokens: model.maxTokens,
    ...(model.preferWebsockets !== undefined
      ? { preferWebsockets: model.preferWebsockets }
      : {}),
    ...(model.headers ? { headers: { ...model.headers } } : {}),
    ...(model.compat ? { compat: aliasCompat(model.compat) } : {}),
  };
}

/**
 * Copy the native row's compat onto the alias row, minus the one field the
 * alias provider must not inherit.
 *
 * `officialEndpoint` describes the endpoint the native model was built for. The
 * alias provider resolves its own from the `baseUrl` it is actually configured
 * with, so carrying the native one over labels a proxied endpoint official and
 * hands it the official budgets. Every other field stays the host's own resolved
 * record, copied unchanged.
 */
function aliasCompat<T>(compat: T): ProviderModelConfig["compat"] {
  const copied = cloneValue(compat) as Record<string, unknown>;
  delete copied.officialEndpoint;
  return copied as ProviderModelConfig["compat"];
}

/**
 * Forward the larger window the host resolves for a model, without deciding it
 * here: no literal limit, no floor, no fallback of its own.
 *
 * The value comes from the host's own resolution on the native model as
 * discovery built it — before the provider is rewritten — so a curated maximum
 * corrects a stale live one and a higher live maximum still wins. It is copied
 * verbatim, and the field stays absent when the host resolves none, or one the
 * host's own model-schema rule would reject (not a positive integer, or
 * smaller than the row's standard window).
 */
function extendedContextWindow(model: Model<Api>): number | undefined {
  const resolved = resolveMaxContextWindow(model);
  if (
    resolved === undefined ||
    !Number.isSafeInteger(resolved) ||
    resolved <= 0
  ) {
    return undefined;
  }
  return resolved >= (model.contextWindow ?? 0) ? resolved : undefined;
}

function rewriteCodexProviderValue(
  value: string,
  aliasProviderId: string,
): string {
  if (value === CODEX_PROVIDER_ID) return aliasProviderId;
  const prefix = `${CODEX_PROVIDER_ID}:`;
  return value.startsWith(prefix)
    ? `${aliasProviderId}${value.slice(CODEX_PROVIDER_ID.length)}`
    : value;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}
