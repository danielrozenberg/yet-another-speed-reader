export type Delay = 'regular' | 'short' | 'long';

export interface TextChunk {
  start: number;
  end: number;
  delay: Delay;
  /** The chunk is only punctuation, and is read together with the word before it. */
  punctuationOnly: boolean;
}

const WORD_CHUNK_MATCHER = /((?:\S\.\s?)+|[^\s\\/—]+)([\s\\/—]|$)/dgu;
const LONG_DELAY_MATCHER = /[.:!?]\W*$/;
const SHORT_DELAY_MATCHER = /[,;—\\/]\W*$/;
const NON_WHITESPACE_CHARACTER_MATCHER = /^\S$/;
const NON_WORD_MATCHER = /^[^\p{L}\p{N}]+$/u;

/**
 * Splits the text of a single text node into the chunks that are highlighted one at a time, as offsets into the text.
 */
export function splitWords(
  text: string,
  hyphenatedWordLengthThreshold: number,
): TextChunk[] {
  const chunks: TextChunk[] = [];

  for (const match of text.matchAll(WORD_CHUNK_MATCHER)) {
    let [start, end] = match.indices?.[1] ?? [];
    let wordText = match[1] || '';
    const wordSeparatorCharacter = match[2] || '';
    if (start === undefined || end === undefined || !wordText.trim()) {
      continue;
    }

    // For long words with hyphens, split them into smaller chunks at the hyphens.
    if (wordText.length > hyphenatedWordLengthThreshold) {
      while (wordText.includes('-')) {
        const [wordTextStart, ...wordTextRest] = wordText.split('-');

        chunks.push({
          start,
          end: start + wordTextStart.length + 1,
          delay: 'regular',
          punctuationOnly: false,
        });

        wordText = wordTextRest.join('-');
        start += wordTextStart.length + 1;
      }
    }

    // If the separator is not a whitespace character, include it as part of the current word.
    if (NON_WHITESPACE_CHARACTER_MATCHER.test(wordSeparatorCharacter)) {
      wordText += wordSeparatorCharacter;
      end += wordSeparatorCharacter.length;
    }

    // Determine the delay type based on punctuation.
    let delay: Delay = 'regular';
    if (LONG_DELAY_MATCHER.test(wordText)) {
      delay = 'long';
    } else if (SHORT_DELAY_MATCHER.test(wordText)) {
      delay = 'short';
    }

    chunks.push({
      start,
      end,
      delay,
      punctuationOnly: NON_WORD_MATCHER.test(wordText),
    });
  }

  return chunks;
}
