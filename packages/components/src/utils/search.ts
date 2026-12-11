export type FuzzyMatch = {
  /** Higher is a better match: compare scores to rank results. */
  score: number;
  /** Positions in the content that matched, ascending, for highlighting. */
  indices: number[];
};

/**
 * Normalizes each character by removing diacritics, handling Unicode compositions, and converting
 * to lowercase, one character at a time so positions in the result match positions in the input.
 */
function normalizeChars(str: string): string[] {
  return Array.from(str, (char) => {
    const folded = char
      .normalize("NFD") // Decompose characters and diacritics
      .replace(/[\u0300-\u036f]/g, "") // Remove diacritical marks
      .normalize("NFKC") // Normalize to composed form
      .toLocaleLowerCase(); // Make it case-insensitive
    return folded[0] ?? char;
  });
}

function isWordStart(chars: string[], index: number): boolean {
  return index === 0 || !/[\p{L}\p{N}]/u.test(chars[index - 1]!);
}

/**
 * Fuzzy string matching that handles typos, transpositions, and works with any language/script.
 * The higher the threshold (0-1), the pickier it is about matches. 0.7 is a good default that
 * catches most typos while avoiding false positives.
 *
 * Words in the query match separately and in any order, so "theme dark" matches "Dark theme".
 * A word found whole beats one found as scattered letters, and a word found at the start of a
 * word in the content beats one found inside a word.
 *
 * @param query The search query to look for
 * @param content The string to search within
 * @param threshold Minimum similarity threshold (0-1), where 1 requires exact match
 * @returns false when the query does not match, otherwise the match: its score for ranking and
 * the matched positions in `content` for highlighting
 */
export function fuzzySearch(
  query: string,
  content: string,
  threshold = 0.7,
): false | FuzzyMatch {
  if (threshold < 0 || threshold > 1) {
    throw new Error("Threshold must be between 0 and 1");
  }
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!content || words.length === 0) {
    return false;
  }

  const contentChars = normalizeChars(content);
  let score = 0;
  const indices = new Set<number>();
  for (const word of words) {
    const wordMatch = matchWord(contentChars, normalizeChars(word), threshold);
    if (!wordMatch) {
      return false;
    }
    score += wordMatch.score;
    wordMatch.indices.forEach((index) => indices.add(index));
  }
  return { score, indices: [...indices].sort((a, b) => a - b) };
}

function matchWord(
  contentChars: string[],
  queryChars: string[],
  threshold: number,
): false | FuzzyMatch {
  if (queryChars.length > contentChars.length) {
    return false;
  }

  // The whole word appears: rank by where (word starts first, then earliest).
  const content = contentChars.join("");
  const word = queryChars.join("");
  let best: FuzzyMatch | false = false;
  for (let at = content.indexOf(word); at !== -1; at = content.indexOf(word, at + 1)) {
    const score = 1 + (isWordStart(contentChars, at) ? 0.5 : 0) + (at === 0 ? 0.2 : 0) - at / 1000;
    if (!best || score > best.score) {
      best = { score, indices: Array.from(queryChars, (_, offset) => at + offset) };
    }
  }
  if (best) {
    return best;
  }

  const scattered = scoreMatch(contentChars, queryChars);
  return scattered.score >= threshold ? scattered : false;
}

function scoreMatch(contentChars: string[], queryChars: string[]): FuzzyMatch {
  let score = 0;
  const indices: number[] = [];
  let contentIndex = 0;
  let queryIndex = 0;
  let lastMatchIndex = -1;

  // Track potential transpositions
  let lastSkippedChar = "";
  let lastSkippedIndex = -1;

  // Scan through content looking for query characters in order
  while (contentIndex < contentChars.length && queryIndex < queryChars.length) {
    const currentQueryChar = queryChars[queryIndex];
    const currentContentChar = contentChars[contentIndex];

    if (currentContentChar === currentQueryChar) {
      // Regular match
      if (lastMatchIndex === -1) {
        score += 1;
      } else {
        score += Math.max(0, 1 - (contentIndex - lastMatchIndex - 1) * 0.1);
      }
      lastMatchIndex = contentIndex;
      indices.push(contentIndex);
      queryIndex++;
      lastSkippedChar = "";
      lastSkippedIndex = -1;
    } else if (
      // Check for transposition with next character
      queryIndex + 1 < queryChars.length &&
      contentIndex + 1 < contentChars.length &&
      currentContentChar === queryChars[queryIndex + 1] &&
      contentChars[contentIndex + 1] === currentQueryChar
    ) {
      // Transposition found - add slightly reduced score
      score += 0.9; // Small penalty for transposition
      lastMatchIndex = contentIndex + 1;
      indices.push(contentIndex, contentIndex + 1);
      queryIndex += 2;
      contentIndex++;
      lastSkippedChar = "";
      lastSkippedIndex = -1;
    } else if (
      // Check for transposition with previously skipped character
      lastSkippedChar === currentQueryChar &&
      contentIndex - lastSkippedIndex <= 2
    ) {
      // Transposition found with previously skipped character
      score += 0.8; // Slightly larger penalty for non-adjacent transposition
      lastMatchIndex = contentIndex;
      indices.push(lastSkippedIndex);
      queryIndex++;
      lastSkippedChar = "";
      lastSkippedIndex = -1;
    } else {
      // No match - track this character for potential later transposition
      lastSkippedChar = currentContentChar;
      lastSkippedIndex = contentIndex;
    }
    contentIndex++;
  }

  // Calculate final similarity score
  const maxScore = queryChars.length;
  const similarity = queryIndex === queryChars.length ? score / maxScore : 0;

  return { score: similarity, indices: [...new Set(indices)].sort((a, b) => a - b) };
}
