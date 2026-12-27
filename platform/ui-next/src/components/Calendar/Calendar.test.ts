import * as React from 'react';
import { render } from '@testing-library/react';
import { Calendar } from './index';

let mockLanguage = 'en-US';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: mockLanguage } }),
}));

function renderMarch(language: string) {
  mockLanguage = language;
  const { container } = render(
    React.createElement(Calendar, {
      mode: 'single',
      captionLayout: 'dropdown',
      defaultMonth: new Date(2026, 2, 1),
      startMonth: new Date(2026, 0),
      endMonth: new Date(2026, 11),
    })
  );
  // Some locales, such as zh, put the year dropdown first.
  const months = Array.from(container.querySelectorAll('select')).find(
    select => select.options.length === 12
  ) as HTMLSelectElement;

  return {
    march: months.options[2].text,
    weekdays: Array.from(container.querySelectorAll('th')).map(th => th.textContent),
  };
}

describe('Calendar language', () => {
  it.each([
    ['en-US', 'Mar', 'Su'],
    ['de', 'Mär', 'Mo'],
    ['fr', 'mars', 'lu'],
    ['es', 'mar', 'lu'],
    ['zh', '3月', '一'],
    // A regional code from the browser uses its base language.
    ['de-DE', 'Mär', 'Mo'],
    ['es-MX', 'mar', 'lu'],
    // A language without a calendar locale uses English.
    ['xx', 'Mar', 'Su'],
  ])('shows the months and weekdays of %s', (language, march, firstWeekday) => {
    const calendar = renderMarch(language);

    expect(calendar.march).toBe(march);
    expect(calendar.weekdays[0]).toBe(firstWeekday);
  });
});
