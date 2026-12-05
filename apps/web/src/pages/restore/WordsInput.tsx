import type { ClipboardEvent } from 'react';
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
  function set(index: number, text: string) {
    const next = [...values];
    next[index] = text;
    onChange(next);
  }

  function paste(index: number, event: ClipboardEvent<HTMLInputElement>) {
    const words = splitWords(event.clipboardData.getData('text'));
    if (words.length < 2) return;
    event.preventDefault();
    const next = [...values];
    words.slice(0, WORD_COUNT - index).forEach((word, offset) => {
      next[index + offset] = word;
    });
    onChange(next);
  }

  return (
    <div className={styles.words}>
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
