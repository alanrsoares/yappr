const pattern = (trait: string) =>
  new RegExp(
    `(?:^|,)\\s*${trait.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(?=,|$)`,
    "i",
  );

export const hasTrait = (description: string, trait: string) =>
  pattern(trait).test(description);

/** Add a trait to a comma-separated voice description, or remove it. */
export function toggleTrait(description: string, trait: string) {
  const parts = hasTrait(description, trait)
    ? description.replace(pattern(trait), "")
    : `${description}, ${trait}`;
  return parts
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .join(", ");
}
