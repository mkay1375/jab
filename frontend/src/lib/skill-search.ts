type SearchableSkill = { name: string; description: string };

function matchesInOrder(name: string, query: string) {
  let start = 0;
  for (const letter of query) {
    const index = name.indexOf(letter, start);
    if (index === -1) return false;
    start = index + letter.length;
  }
  return true;
}

function rank(skill: SearchableSkill, query: string, fuzzyQuery: string) {
  const name = skill.name.toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;

  const words = name.split(/[-_:.\s]+/);
  if (words.some((word) => word.startsWith(query))) return 2;
  if (name.includes(query)) return 3;

  const initials = words.map((word) => word[0]).join('');
  if (initials.startsWith(query) || words.join('').startsWith(query)) return 4;
  if (matchesInOrder(name.replaceAll('_', '-'), fuzzyQuery)) {
    // For "mrg", prefer merge-prs over build-and-merge.
    return name.startsWith(query[0]) ? 5 : 6;
  }

  // Skipping letters in long descriptions would match most short queries.
  if (skill.description.toLowerCase().includes(query)) return 7;
}

export function searchSkills<T extends SearchableSkill>(
  options: T[],
  text: string,
) {
  const query = text.toLowerCase();
  if (!query) return options;

  const fuzzyQuery = query.replaceAll('_', '-');
  const matches = [];
  for (const skill of options) {
    const score = rank(skill, query, fuzzyQuery);
    if (score !== undefined) matches.push({ skill, score });
  }
  // Stable sorting preserves Codex's order, including same-name skills.
  return matches.sort((a, b) => a.score - b.score).map(({ skill }) => skill);
}
