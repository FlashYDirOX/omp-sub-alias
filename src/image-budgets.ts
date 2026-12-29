import { AXES } from "@oh-my-pi/pi-catalog/compat/axes";
import { resolveCatalogAxis } from "@oh-my-pi/pi-catalog/compat/resolve";
import type { Api } from "@oh-my-pi/pi-ai";

/**
 * The catalog rule directives that carry a deployment's per-request image
 * budgets. An alias provider is a fresh provider id, so none of the native
 * provider's rules reach it: the host would see no budget at all for the alias
 * rows. These are the ones that matter for images.
 */
const BUDGET_DIRECTIVES = [
  "image-count-budget",
  "official-image-count-budget",
  "inline-image-byte-budget",
] as const;

/**
 * Probed against the native provider's rules under an id no model selector can
 * name, so the values read are the provider's own assignments and never one
 * model's override. A provider-wide runtime rule is the only shape the alias
 * registration can express, and the native provider assigns these provider-wide.
 */
const POLICY_PROBE_MODEL_ID = "__omp-sub-alias-image-budget__";

/**
 * Read the native provider's image budgets out of the installed host's rules,
 * as rule directives the alias provider can register.
 *
 * Nothing here names a budget: the values come from the host's own rule table,
 * so a host that changes them, or one that no longer knows a directive, is
 * followed rather than contradicted. A directive the host does not know is
 * dropped, and the caller registers what remains.
 */
export function nativeImageBudgetRules(
  provider: string,
  api: Api,
): Record<string, number> {
  const directives: Record<string, number> = {};
  for (const directive of BUDGET_DIRECTIVES) {
    const axis = AXES[directive];
    if (!axis || axis.set !== "catalog") continue;
    const value = resolveCatalogAxis(
      { provider, api, id: POLICY_PROBE_MODEL_ID },
      axis.key,
    );
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value <= 0 ||
      !Number.isInteger(value)
    ) {
      continue;
    }
    directives[directive] = value;
  }
  return directives;
}