/** @param {import("./store.mjs").Requirement} requirement @param {number} number */
export function isGithubRequirement(requirement, number) {
  return requirement.remote?.provider === "github" && requirement.remote.number === number;
}
