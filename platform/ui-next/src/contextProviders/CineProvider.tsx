import React, { createContext, useContext, useEffect, useReducer } from 'react';

const DEFAULT_STATE = {
  isCineEnabled: false,
  cines: {
    /*
     * viewportId: { isPlaying: false, frameRate: 24 };
     */
  },
};

const DEFAULT_CINE = { isPlaying: false, frameRate: 24 };

export const CineContext = createContext(null);

function bindings(state, dispatch) {
  return {
    getState: () => state,
    setCine: payload => dispatch({ type: 'SET_CINE', payload }),
    setIsCineEnabled: payload => dispatch({ type: 'SET_IS_CINE_ENABLED', payload }),
  };
}

export default function CineProvider({ children, service }) {
  const reducer = (state, action) => {
    switch (action.type) {
      case 'SET_CINE': {
        const { id, frameRate, isPlaying = undefined } = action.payload;
        const linked = service.getSyncedViewports(id).map(peer => peer.viewportId);
        let cines = state.cines;
        for (const viewportId of [id, ...linked]) {
          const current = cines[viewportId];
          const fps = frameRate ?? current?.frameRate ?? DEFAULT_CINE.frameRate;
          const playing = isPlaying ?? current?.isPlaying ?? DEFAULT_CINE.isPlaying;
          if (current?.frameRate === fps && current?.isPlaying === playing) continue;
          if (cines === state.cines) cines = { ...cines };
          cines[viewportId] = { id: viewportId, frameRate: fps, isPlaying: playing };
        }
        return cines === state.cines ? state : { ...state, cines };
      }
      case 'SET_IS_CINE_ENABLED': {
        return state.isCineEnabled === action.payload
          ? state
          : { ...state, isCineEnabled: action.payload };
      }
      default:
        return action.payload;
    }
  };

  const [state, dispatch] = useReducer(reducer, DEFAULT_STATE);

  useEffect(() => {
    service?.setServiceImplementation(bindings(state, dispatch));
  }, [service, state]);

  const api = {
    ...bindings(state, dispatch),
    setIsCineEnabled: isCineEnabled => service.setIsCineEnabled(isCineEnabled),
    playClip: (element, playClipOptions) => service.playClip(element, playClipOptions),
    stopClip: (element, stopClipOptions) => service.stopClip(element, stopClipOptions),
    setViewportCineClosed: viewportId => service.setViewportCineClosed(viewportId),
    clearViewportCineClosed: viewportId => service.clearViewportCineClosed(viewportId),
    isViewportCineClosed: viewportId => service.isViewportCineClosed(viewportId),
  };

  return <CineContext.Provider value={[state, api]}>{children}</CineContext.Provider>;
}

export const useCine = () => useContext(CineContext);
