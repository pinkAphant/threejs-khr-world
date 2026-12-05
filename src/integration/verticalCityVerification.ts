export interface IdentifiedVerificationCheck {
  id: string;
}

/** Fail closed when a verifier refactor omits, duplicates, or adds a check. */
export function assertCompleteCheckCoverage(
  expectedIds: readonly string[],
  checks: readonly IdentifiedVerificationCheck[],
  label: string,
): void {
  const expected = new Set(expectedIds);
  const actual = new Set<string>();
  for (const check of checks) {
    if (actual.has(check.id)) throw new Error(`duplicate ${label} verification: ${check.id}`);
    actual.add(check.id);
  }
  const unexpected = [...actual].filter((id) => !expected.has(id));
  if (unexpected.length > 0) throw new Error(`unexpected ${label} verification: ${unexpected.join(", ")}`);
  const missing = expectedIds.filter((id) => !actual.has(id));
  if (missing.length > 0) throw new Error(`${label} verification missing: ${missing.join(", ")}`);
}
