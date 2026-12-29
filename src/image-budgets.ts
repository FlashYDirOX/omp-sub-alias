import { AXES } from "@oh-my-pi/pi-catalog/compat/axes";
import { resolveCatalogAxes } from "@oh-my-pi/pi-catalog/compat/resolve";
import type { Api } from "@oh-my-pi/pi-ai";

/**
 * The catalog rule directives that carry a deployment's per-request image
 * budgets. An alias is its own provider id, so none of the native provider's
 * rules reach its rows and the host would see no budget at all. These are the
 * ones that matter for images; `request-body-byte-limit` is deliberately not
 * forwarded, since the alias registers a provider-wide rule it cannot attribute
 * to one deployment.
 */
const BUDGET_DIRECTIVES = [
  "image-count-budget",
  "official-image-count-budget",
  "inline-image-byte-budget",
] as const;

/**
 * Probed under an id no model selector can name, so the values read are the
 * provider's own assignments and never one model's override. The alias
 * registration can only express provider-wide rules, which is the shape the
 * native provider uses for these.
 */
const POLICY_PROBE_MODEL_ID = "__omp-sub-alias-image-budget__";

/**
 * Read the native provider's image budgets out of the installed host's rule
 * table, as the rule directives the alias provider registers.
 *
 * Nothing here names a budget. The host's own resolver reads them for the
 * provider, so a host that changes a budget, or one that no longer knows a
 * directive, is followed rather than contradicted: an unknown directive yields
 * nothing, and the caller registers what remains. `resolveCatalogAxes` is the
 * surface both the current and the legacy host line export, so this stays loadable.
 */
export function nativeImageBudgetRules(
  provider: string,
  api: Api,
): Record<string, number> {
  const axes = resolveCatalogAxes({
    provider,
    api,
    id: POLICY_PROBE_MODEL_ID,
  });
  const directives: Record<string, number> = {};
  for (const directive of BUDGET_DIRECTIVES) {
    const axis = AXES[directive];
    if (!axis || axis.set !== "catalog") continue;
    const value = axes[axis.key];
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