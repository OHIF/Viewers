import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HoverCard, HoverCardContent, HoverCardTrigger } from './HoverCard';

const wait = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
const card = () => screen.queryByText('Statistics');

/** Opens the card from its trigger and moves the pointer into the card. */
function openCard() {
  render(
    <HoverCard
      openDelay={300}
      closeDelay={300}
    >
      <HoverCardTrigger asChild>
        <button>Liver</button>
      </HoverCardTrigger>
      <HoverCardContent>Statistics</HoverCardContent>
    </HoverCard>
  );
  const trigger = screen.getByText('Liver');
  fireEvent.pointerEnter(trigger);
  wait(300);
  expect(card()).not.toBeNull();
  fireEvent.pointerLeave(trigger);
  fireEvent.pointerEnter(card());
  return trigger;
}

describe('HoverCard', () => {
  beforeAll(() => {
    global.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  it('stays closed after Escape, also right after the pointer entered the card', () => {
    openCard();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(card()).toBeNull();
    wait(1000);
    expect(card()).toBeNull();
  });

  it('opens again when the pointer comes back to the trigger', () => {
    const trigger = openCard();
    fireEvent.keyDown(document, { key: 'Escape' });
    wait(1000);
    fireEvent.pointerEnter(trigger);
    wait(300);
    expect(card()).not.toBeNull();
  });

  it('closes when the pointer leaves the card', () => {
    openCard();
    fireEvent.pointerLeave(card());
    wait(300);
    expect(card()).toBeNull();
  });
});
