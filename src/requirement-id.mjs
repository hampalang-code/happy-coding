export const REQUIREMENT_ID_SOURCE = String.raw`REQ-\d{4}`;
export const REQUIREMENT_FILE_PATTERN = new RegExp(`^${REQUIREMENT_ID_SOURCE}\\.md$`);
const REQUIREMENT_ID_PATTERN = new RegExp(`^${REQUIREMENT_ID_SOURCE}$`);

/** @param {unknown} value */
export function isRequirementId(value) {
  return typeof value === "string" && REQUIREMENT_ID_PATTERN.test(value);
}

/** @param {number} value */
export function formatRequirementId(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 9999) {
    throw new RangeError("Requirement ID number must be between 1 and 9999");
  }
  return `REQ-${String(value).padStart(4, "0")}`;
}

/** @param {string} id */
export function requirementIdNumber(id) {
  if (!isRequirementId(id)) throw new TypeError(`Invalid requirement ID: ${id}`);
  return Number(id.slice(4));
}
