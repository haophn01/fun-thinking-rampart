import { useRef, type ClipboardEvent } from 'react';
import { TextField } from '../../look';
import styles from './restore.module.css';

export const WORD_COUNT = 6;

export interface WordsInputProps {
  /** The six boxes' text, in order. */
  values: readonly string[];
  onChange: (values: string[]) => void;
  /** Disables every box while a request is out. */
  disabled?: boolean | undefined;
}

/** A pasted run of words, split where the sheet's words are split: spaces, lines and commas. */
export function splitWords(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((word) => word.trim().toLowerCase())
    .filter((word) => word !== '');
}

/** The six words as they will be sent: trimmed and lower case. */
export function cleanWords(values: readonly string[]): string[] {
  return values.map((value) => value.trim().toLowerCase());
}

/** Six boxes for the Recovery Sheet's words. Pasting the whole sheet into one fills them all. */
export function WordsInput({ values, onChange, disabled }: WordsInputProps) {
  const holder = useRef<HTMLDivElement>(null);

  function focusBox(index: number) {
    const box = holder.current?.querySelectorAll('input')[Math.min(index, WORD_COUNT - 1)];
    box?.focus();
    // What is in the box is replaced by what comes next.
    box?.select();
  }

  /** Several words in one box (pasted or auto-filled) spread over the boxes. */
  function spread(index: number, words: string[]) {
    const next = [...values];
    const used = words.slice(0, WORD_COUNT - index);
    used.forEach((word, offset) => {
      next[index + offset] = word;
    });
    onChange(next);
    focusBox(index + used.length);
  }

  function set(index: number, text: string) {
    const words = splitWords(text);
    if (words.length >= 2) {
      spread(index, words);
      return;
    }
    const next = [...values];
    // A space ends a word: it stays, and the next box takes the cursor.
    const ended = words.length === 1 && /\s$/.test(text);
    next[index] = ended ? (words[0] ?? '') : text;
    onChange(next);
    if (ended) focusBox(index + 1);
  }

  function paste(index: number, event: ClipboardEvent<HTMLInputElement>) {
    const words = splitWords(event.clipboardData.getData('text'));
    if (words.length < 2) return;
    event.preventDefault();
    spread(index, words);
  }

  return (
    <div ref={holder} className={styles.words}>
      {Array.from({ length: WORD_COUNT }, (_, index) => (
        <TextField
          key={index}
          label={`Word ${String(index + 1)}`}
          value={values[index] ?? ''}
          disabled={disabled}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => {
            set(index, event.target.value);
          }}
          onPaste={(event) => {
            paste(index, event);
          }}
        />
      ))}
    </div>
  );
}
