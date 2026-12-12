export const starterSkills = [
  {
    name: "Impeccable",
    path: "impeccable/SKILL.md",
    description:
      "Design interfaces and review usability, layout and accessibility.",
    source: "https://impeccable.style/",
    template: "design",
  },
  {
    name: "Pixelcore",
    path: "pixelcore/SKILL.md",
    description:
      "Build pixel art games with layered scenes, lighting and motion.",
    source: "https://github.com/xikhar/pixelcore",
    template: "prototyper",
  },
  {
    name: "Verify Local",
    path: "verify-local/SKILL.md",
    description:
      "Test service reliability with fault injection and exact replay.",
    source: "https://github.com/s1liconcow/verify-local",
    template: "engineer",
  },
];

export const projectRepos = (state) =>
  state.repos.filter((r) => !r.skillLibrary);
export function starterSkill(library, ref) {
  if (library && ref.repo === library.id)
    return starterSkills.find((s) => s.path === ref.path);
}
export const enabledSkills = (skills) =>
  skills.filter((s) => s.enabled !== false);
export const maxSkills = 6;
export const maxSkillBytes = 32768;
