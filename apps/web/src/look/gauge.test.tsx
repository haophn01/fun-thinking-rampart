import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  AnswerBlock,
  ChoiceList,
  GaugeGrid,
  GaugeTile,
  ITDetails,
  StepsList,
  WizardFrame,
  type Choice,
  type GaugeState,
} from './index';

describe('AnswerBlock', () => {
  it('the answer block holds one thing to do and one button', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { unmount } = render(
      <AnswerBlock
        kind="todo"
        title="Make this network private"
        text="Other computers can't reach Rampart yet."
        action={{ label: 'Show me how', onClick }}
      />,
    );
    const todo = screen.getByRole('region', { name: /1 THING TO DO/ });
    expect(todo).toHaveAttribute('data-kind', 'todo');
    expect(within(todo).getByText('1 THING TO DO')).toBeInTheDocument();
    expect(within(todo).getAllByRole('heading')).toHaveLength(1);
    expect(within(todo).getByRole('heading')).toHaveTextContent('Make this network private');
    expect(todo).toHaveAccessibleName('1 THING TO DO Make this network private');
    expect(within(todo).getByText("Other computers can't reach Rampart yet.")).toBeInTheDocument();
    const buttons = within(todo).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent('Show me how');
    await user.click(buttons[0] as HTMLElement);
    expect(onClick).toHaveBeenCalledTimes(1);
    unmount();

    render(<AnswerBlock kind="ok" title="Rampart is looking after your data" />);
    const ok = screen.getByRole('region', { name: /ALL OK/ });
    expect(ok).toHaveAttribute('data-kind', 'ok');
    expect(within(ok).getByText('ALL OK')).toBeInTheDocument();
    expect(within(ok).getAllByRole('heading')).toHaveLength(1);
    expect(within(ok).queryAllByRole('button')).toHaveLength(0);
    expect(within(ok).queryByText('1 THING TO DO')).toBeNull();
  });

  it('keeps its one button while it is busy, and ignores presses then', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <AnswerBlock
        kind="todo"
        title="Turn on disk encryption"
        action={{ label: 'Checking…', onClick, disabled: true }}
      />,
    );
    const button = screen.getByRole('button', { name: 'Checking…' });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(button).toBeDisabled();
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('puts its title at the heading level it is given', () => {
    render(<AnswerBlock kind="ok" title="All good" headingLevel={1} />);
    expect(screen.getByRole('heading', { level: 1, name: 'All good' })).toBeInTheDocument();
  });
});

describe('GaugeTile', () => {
  const WORD: Record<GaugeState, string> = { go: 'GO', nogo: 'NO GO', na: '—' };

  it('a gauge tile always says its state in words', () => {
    render(
      <GaugeGrid label="Checks">
        <GaugeTile state="go" line="Rampart is running" />
        <GaugeTile state="nogo" line="Other computers can reach Rampart" />
        <GaugeTile state="na" line="Couldn't check" />
      </GaugeGrid>,
    );
    const grid = screen.getByRole('list', { name: 'Checks' });
    const tiles = within(grid).getAllByRole('listitem');
    expect(tiles).toHaveLength(3);
    const states: GaugeState[] = ['go', 'nogo', 'na'];
    const lines = ['Rampart is running', 'Other computers can reach Rampart', "Couldn't check"];
    tiles.forEach((tile, i) => {
      const state = states[i] as GaugeState;
      const word = WORD[state];
      expect(tile).toHaveAttribute('data-state', state);
      // The word is in the text and in the name: colour is never the only signal.
      expect(tile.textContent).toBe(`${word}${lines[i] ?? ''}`);
      expect(tile).toHaveAccessibleName(`${word} ${lines[i] ?? ''}`);
    });
    // NO GO is its own word, never GO with a colour change.
    expect(tiles[1]).not.toHaveAccessibleName(/^GO /);
  });

  it('a tile holds an optional slot', () => {
    const { unmount } = render(
      <GaugeGrid label="Checks">
        <GaugeTile state="nogo" line="Stored files were checked">
          <p>One file has a threat.</p>
          <button type="button">Check all files now</button>
        </GaugeTile>
      </GaugeGrid>,
    );
    const tile = within(screen.getByRole('list', { name: 'Checks' })).getByRole('listitem');
    const line = within(tile).getByText('Stored files were checked');
    const words = within(tile).getByText('One file has a threat.');
    const button = within(tile).getByRole('button', { name: 'Check all files now' });
    // Inside the tile, under its line, in the order given.
    expect(line.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(words.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tile.textContent).toBe(
      'NO GOStored files were checkedOne file has a threat.Check all files now',
    );
    // The slot never joins the tile's name: it stays plug + line.
    expect(tile).toHaveAccessibleName('NO GO Stored files were checked');
    unmount();

    // No children (or nothing to show) renders the tile as before: the plug and the line only.
    for (const empty of [undefined, null, false]) {
      const view = render(
        <GaugeGrid label="Checks">
          <GaugeTile state="go" line="Rampart is running">
            {empty}
          </GaugeTile>
        </GaugeGrid>,
      );
      const only = within(screen.getByRole('list', { name: 'Checks' })).getByRole('listitem');
      expect(only.children).toHaveLength(2);
      expect(only.textContent).toBe('GORampart is running');
      expect(only).toHaveAccessibleName('GO Rampart is running');
      view.unmount();
    }
  });
});

describe('WizardFrame', () => {
  it('the wizard frame shows its step and one primary button', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <WizardFrame
        progress={{ step: 3, of: 4 }}
        title="Who helps you with Rampart?"
        primary={{ label: 'Next' }}
        onSubmit={onSubmit}
      >
        <p>One question on this screen.</p>
      </WizardFrame>,
    );
    const form = screen.getByRole('form', { name: 'Who helps you with Rampart?' });
    expect(within(form).getByText('STEP 3 OF 4')).toBeInTheDocument();
    const scale = within(form).getByRole('progressbar', { name: 'STEP 3 OF 4' });
    expect(scale).toHaveAttribute('aria-valuemin', '0');
    expect(scale).toHaveAttribute('aria-valuemax', '4');
    expect(scale).toHaveAttribute('aria-valuenow', '3');
    expect(scale).toHaveAttribute('aria-valuetext', 'Step 3 of 4');
    expect(
      within(form).getByRole('heading', { level: 1, name: 'Who helps you with Rampart?' }),
    ).toBeInTheDocument();
    const buttons = within(form).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    const next = buttons[0] as HTMLElement;
    expect(next).toHaveTextContent('Next');
    expect(next).toHaveAttribute('type', 'submit');
    expect(next).toHaveAttribute('data-variant', 'primary');
    expect(next).toHaveAttribute('data-tone', 'next');
    await user.click(next);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('submits once on Enter in a field, and not while its button is disabled', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const { rerender } = render(
      <WizardFrame
        progress={{ step: 3, of: 4 }}
        title="Who helps you?"
        primary={{ label: 'Next' }}
        onSubmit={onSubmit}
      >
        <label>
          Name <input />
        </label>
      </WizardFrame>,
    );
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Sam{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(
      <WizardFrame
        progress={{ step: 3, of: 4 }}
        title="Who helps you?"
        primary={{ label: 'Saving…', disabled: true }}
        onSubmit={onSubmit}
      >
        <label>
          Name <input />
        </label>
      </WizardFrame>,
    );
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'Name' }), '{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('marks the finish button blue, and leaves out the counter when it has no step', () => {
    render(
      <WizardFrame
        title="Use Rampart on other computers"
        primary={{ label: 'Finish', tone: 'finish' }}
        onSubmit={() => undefined}
      />,
    );
    expect(screen.getByRole('button', { name: 'Finish' })).toHaveAttribute('data-tone', 'finish');
    expect(screen.queryByText(/STEP \d+ OF \d+/)).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it.each([
    [0, 4],
    [5, 4],
    [1.5, 4],
    [1, 0],
    [Number.NaN, 4],
  ])('refuses step %s of %s', (step, of) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() =>
      render(
        <WizardFrame
          progress={{ step, of }}
          title="Bad"
          primary={{ label: 'Next' }}
          onSubmit={() => undefined}
        />,
      ),
    ).toThrow(RangeError);
    vi.restoreAllMocks();
  });
});

const HELPER_CHOICES: readonly Choice<'someone' | 'nobody'>[] = [
  { value: 'someone', label: 'Someone helps us', recommended: true },
  { value: 'nobody', label: 'No one yet', description: 'You can add someone later.' },
];

function LiveChoices() {
  const [value, setValue] = useState<'someone' | 'nobody' | undefined>(undefined);
  return (
    <>
      <ChoiceList
        legend="Who helps you with Rampart?"
        choices={HELPER_CHOICES}
        value={value}
        onChange={setValue}
      />
      <p>chosen: {value ?? 'none'}</p>
    </>
  );
}

describe('ChoiceList', () => {
  it('choices are one radio group with the recommended one marked', async () => {
    const user = userEvent.setup();
    render(<LiveChoices />);
    const groups = screen.getAllByRole('radiogroup');
    expect(groups).toHaveLength(1);
    const group = groups[0] as HTMLElement;
    expect(group).toHaveAccessibleName('Who helps you with Rampart?');
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    const names = new Set(radios.map((radio) => radio.getAttribute('name')));
    expect(names.size).toBe(1);
    expect([...names][0]).toBeTruthy();

    // Exactly one choice is named "Recommended", and it is marked for the look.
    const recommended = within(group).getAllByRole('radio', { name: /Recommended/ });
    expect(recommended).toHaveLength(1);
    expect(recommended[0]).toHaveAccessibleName('Someone helps us Recommended');
    expect(recommended[0]?.closest('[data-recommended]')).toHaveAttribute(
      'data-recommended',
      'true',
    );
    const other = within(group).getByRole('radio', { name: 'No one yet' });
    expect(other.closest('[data-recommended]')).toBeNull();
    expect(other).toHaveAccessibleDescription('You can add someone later.');

    // Nothing is chosen until the shop chooses.
    for (const radio of radios) expect(radio).not.toBeChecked();

    await user.click(within(group).getByText('Someone helps us'));
    expect(recommended[0]).toBeChecked();
    expect(screen.getByText('chosen: someone')).toBeInTheDocument();

    // Arrow keys move the choice, as in any radio group.
    await user.keyboard('{ArrowDown}');
    expect(other).toBeChecked();
    expect(other).toHaveFocus();
    expect(screen.getByText('chosen: nobody')).toBeInTheDocument();
    await user.keyboard('{ArrowUp}');
    expect(recommended[0]).toBeChecked();
    expect(screen.getByText('chosen: someone')).toBeInTheDocument();
  });

  it('can hide its legend while keeping the group named', () => {
    render(
      <ChoiceList
        legend="Who helps you?"
        legendHidden
        choices={HELPER_CHOICES}
        value="nobody"
        onChange={() => undefined}
      />,
    );
    expect(screen.getByRole('radiogroup', { name: 'Who helps you?' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'No one yet' })).toBeChecked();
  });

  it('selects nothing for a value it does not list, and locks every choice when disabled', () => {
    render(
      <ChoiceList
        legend="Who helps you?"
        choices={HELPER_CHOICES}
        value={'other' as 'nobody'}
        onChange={() => undefined}
        disabled
      />,
    );
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).not.toBeChecked();
      expect(radio).toBeDisabled();
    }
  });

  it('refuses more than one recommended choice', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() =>
      render(
        <ChoiceList
          legend="Pick"
          choices={[
            { value: 'a', label: 'A', recommended: true },
            { value: 'b', label: 'B', recommended: true },
          ]}
          value={undefined}
          onChange={() => undefined}
        />,
      ),
    ).toThrow(RangeError);
    vi.restoreAllMocks();
  });
});

describe('ITDetails', () => {
  it('IT details stay hidden until asked for', async () => {
    const user = userEvent.setup();
    render(
      <ITDetails>
        <ul>
          <li>Version 1.0.0</li>
          <li>Data folder C:\ProgramData\Rampart</li>
        </ul>
      </ITDetails>,
    );
    const button = screen.getByRole('button', { name: 'Details for your IT helper' });
    const detail = screen.getByText('Version 1.0.0');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(detail).not.toBeVisible();
    const panelId = button.getAttribute('aria-controls') ?? '';
    expect(panelId).not.toBe('');
    const panel = document.getElementById(panelId);
    expect(panel).toContainElement(detail);

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(detail).toBeVisible();

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(detail).not.toBeVisible();
  });

  it('opens each instance on its own', async () => {
    const user = userEvent.setup();
    render(
      <>
        <ITDetails>first</ITDetails>
        <ITDetails>second</ITDetails>
      </>,
    );
    const [one, two] = screen.getAllByRole('button', { name: 'Details for your IT helper' });
    expect(one?.getAttribute('aria-controls')).not.toBe(two?.getAttribute('aria-controls'));
    await user.click(one as HTMLElement);
    expect(screen.getByText('first')).toBeVisible();
    expect(screen.getByText('second')).not.toBeVisible();
  });
});

describe('StepsList', () => {
  it('numbers each step in a balloon, in order', () => {
    render(
      <StepsList
        label="How to make this network private"
        steps={['Open Settings', 'Choose Network', 'Pick Private']}
      />,
    );
    const list = screen.getByRole('list', { name: 'How to make this network private' });
    expect(list.tagName).toBe('OL');
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      '1Open Settings',
      '2Choose Network',
      '3Pick Private',
    ]);
    items.forEach((item, i) => {
      expect(item.querySelector('[data-balloon]')).toHaveTextContent(String(i + 1));
    });
  });

  it('shows nothing when it has no steps', () => {
    const { container } = render(<StepsList steps={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
