import React from 'react';
import { act, render } from '@testing-library/react';
import CineProvider from './CineProvider';

it('updates synchronized panes without mutating a previous state or another viewer', () => {
  let api;
  const service = {
    setServiceImplementation: impl => {
      api = impl;
    },
    getSyncedViewports: id => (id === 'left' ? [{ viewportId: 'linked' }] : []),
  };
  const mount = () => render(React.createElement(CineProvider, { service, children: null }));
  const first = mount();
  const initial = api.getState();
  act(() => api.setCine({ id: 'left', isPlaying: true, frameRate: 6 }));
  const started = api.getState();
  expect(started.cines.left).toMatchObject({ id: 'left', isPlaying: true, frameRate: 6 });
  expect(started.cines.linked).toMatchObject({ id: 'linked', isPlaying: true, frameRate: 6 });
  expect(initial.cines).toEqual({});
  expect(started).not.toHaveProperty('left');
  act(() => api.setCine({ id: 'right', isPlaying: false, frameRate: 20 }));
  expect(api.getState().cines.left).toBe(started.cines.left);
  expect(started.cines.right).toBeUndefined();
  first.unmount();
  mount();
  expect(api.getState().cines).toEqual({});
});
