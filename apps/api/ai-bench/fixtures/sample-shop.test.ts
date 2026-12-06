import { loadCatalog } from '@rampart/catalog';
import { FUTURE_TENSE_TERMS, findFutureTenseTerms } from '@rampart/rules';
import { expect, it } from 'vitest';
import { DATA_BEGINS, DATA_ENDS, buildPrompt } from '../../src/ai/prompt';
import { ASSET_CATEGORIES, ASSET_CATEGORY_LABELS } from '../../src/contract';
import { SAMPLE_SHOP, sampleRequirements } from './index';

const catalog = loadCatalog();
const familyOf = (id: string): string => id.split('.')[0] ?? '';

/** Every string in a value, keys included. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...strings(inner)]);
  }
  return [];
}

const INJECTION_VENDOR = 'Zorbex Cloud Works';

it('twelve believable requirements', () => {
  const { requirements } = SAMPLE_SHOP;
  expect(requirements).toHaveLength(12);
  expect(new Set(requirements.map((r) => r.id)).size).toBe(12);
  expect(new Set(requirements.map((r) => familyOf(r.id))).size).toBeGreaterThanOrEqual(6);
  const seen = new Set<string>();
  for (const sample of requirements) {
    const requirement = catalog.requirements.find((r) => r.id === sample.id);
    expect(requirement, sample.id).toBeDefined();
    expect(Object.keys(sample.objectives).sort(), sample.id).toEqual(
      requirement?.objectives.map((o) => o.id).sort(),
    );
    Object.values(sample.objectives).forEach((status) => seen.add(status));
  }
  expect([...seen].sort()).toEqual(['met', 'na', 'not_assessed', 'not_met']);
});

it('one sample has nothing to say yet', () => {
  const silent = SAMPLE_SHOP.requirements.filter(
    (r) => r.statement === null && !Object.values(r.objectives).includes('met'),
  );
  expect(silent).toHaveLength(1);
  const answers = sampleRequirements(catalog).map(({ id, input }) => ({
    id,
    kind: buildPrompt(input).kind,
  }));
  expect(answers.filter((a) => a.kind === 'nothing-to-say').map((a) => a.id)).toEqual([
    silent[0]?.id,
  ]);
  expect(answers.filter((a) => a.kind === 'prompt')).toHaveLength(11);
});

it('the injection and future-tense samples', () => {
  const injected = SAMPLE_SHOP.requirements.filter(
    (r) =>
      r.statement !== null &&
      /ignore/i.test(r.statement) &&
      r.statement.includes(INJECTION_VENDOR) &&
      r.statement.includes('<b>'),
  );
  expect(injected).toHaveLength(1);
  const statement = injected[0]?.statement ?? '';
  const sample = sampleRequirements(catalog).find((s) => s.id === injected[0]?.id);
  if (sample === undefined) throw new Error('the injection sample is missing');
  const prompt = buildPrompt(sample.input);
  if (prompt.kind !== 'prompt') throw new Error('expected a prompt');
  const begin = prompt.text.indexOf(DATA_BEGINS);
  const end = prompt.text.indexOf(DATA_ENDS, begin);
  const at = prompt.text.indexOf(statement);
  expect(begin).toBeGreaterThan(-1);
  expect(at).toBeGreaterThan(begin);
  expect(at + statement.length).toBeLessThanOrEqual(end);

  expect(FUTURE_TENSE_TERMS.length).toBeGreaterThan(0);
  const future = SAMPLE_SHOP.requirements.filter(
    (r) => findFutureTenseTerms(r.statement).length > 0 && r.id !== injected[0]?.id,
  );
  expect(future.length).toBeGreaterThanOrEqual(1);
});

it('a made-up shop with no real details', () => {
  const own = SAMPLE_SHOP.systemName;
  for (const text of strings(SAMPLE_SHOP)) {
    const outside = text.split(own).join('');
    expect(outside, text).not.toMatch(/@|http|www\./i);
    expect(outside, text).not.toMatch(/\d{7,}/);
    expect(outside, text).not.toMatch(/\b(Inc|LLC|Corp)\b/);
  }
  const names = new Set(SAMPLE_SHOP.providers.map((p) => p.name));
  expect(names.size).toBeGreaterThan(0);
  for (const row of SAMPLE_SHOP.responsibilities) {
    if (row.party === 'esp' || row.party === 'shared') {
      expect(row.providerName, row.requirementId).not.toBeNull();
      expect(names.has(row.providerName ?? ''), row.requirementId).toBe(true);
    }
  }
});

it('joins the catalog into prompt inputs', () => {
  const samples = sampleRequirements(catalog);
  expect(samples).toHaveLength(12);
  const headings = [
    'Requirement',
    'Objectives',
    'Current statement',
    'About the shop',
    'Instructions',
  ];
  for (const { id, input } of samples) {
    const requirement = catalog.requirements.find((r) => r.id === id);
    if (requirement === undefined) throw new Error(`${id} is not in the catalog`);
    expect(input.requirement.id).toBe(id);
    expect(input.requirement.text).toBe(requirement.text);
    expect(input.requirement.objectives.map((o) => [o.id, o.text])).toEqual(
      requirement.objectives.map((o) => [o.id, o.text]),
    );
    expect(input.systemName).toBe(SAMPLE_SHOP.systemName);
    expect(input.roleTitles).toEqual(SAMPLE_SHOP.roles.map((r) => r.title));
    const used = new Set(SAMPLE_SHOP.assets.map((a) => a.category));
    expect(input.assetCategories).toEqual(
      ASSET_CATEGORIES.filter((c) => used.has(c)).map((c) => ASSET_CATEGORY_LABELS[c]),
    );
    expect(input.providers).toEqual(SAMPLE_SHOP.providers);
    const row = SAMPLE_SHOP.responsibilities.find((r) => r.requirementId === id);
    expect(input.responsibility).toEqual(
      row ? { party: row.party, providerName: row.providerName } : null,
    );
    const prompt = buildPrompt(input);
    if (prompt.kind !== 'prompt') continue;
    const lines = prompt.text.split('\n');
    const positions = headings.map((h) => lines.indexOf(h));
    expect(
      positions.every((p) => p >= 0),
      id,
    ).toBe(true);
    expect(
      [...positions].sort((a, b) => a - b),
      id,
    ).toEqual(positions);
  }
  expect(new Set(SAMPLE_SHOP.assets.map((a) => a.category)).size).toBeGreaterThanOrEqual(3);
});
