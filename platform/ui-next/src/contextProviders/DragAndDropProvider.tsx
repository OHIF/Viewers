import React from 'react';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';

export default function DragAndDropProvider({
  children,
}: React.PropsWithChildren): React.ReactElement {
  return React.createElement(DndProvider, { backend: HTML5Backend }, children);
}
