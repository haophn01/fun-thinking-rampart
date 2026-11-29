/**
 * A check the tool stops on: an expected refusal, printed as its detail lines and then
 * `RESULT: FAILED: <reason>`. Neither the reason nor a detail ever holds a stored value or a
 * secret; they name tables, keys, columns, files and settings.
 */
export class Refusal extends Error {
  readonly reason: string;
  readonly details: readonly string[];

  constructor(reason: string, details: readonly string[] = []) {
    super(reason);
    this.name = 'Refusal';
    this.reason = reason;
    this.details = details;
  }
}
