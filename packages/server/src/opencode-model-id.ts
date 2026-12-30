// OpenCode uses provider/model; routers may namespace a model as vendor/model.
const base = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)+$/;
const variant = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
/** A single, bounded argv token. Do not strip namespaces, invent a provider, or accept paths/flags. */
export function isOpenCodeModelId(value: unknown, allowVariant = false): value is string {
  if (typeof value !== 'string' || value.length > 512 || /\s/.test(value)) return false;
  const [id, tier, ...extra] = value.split('#');
  return !extra.length && base.test(id!) && (tier === undefined || (allowVariant && variant.test(tier)));
}
