import React, { useSyncExternalStore } from 'react';
import { useSystem } from '@ohif/core/src/contextProviders/SystemProvider';
import { CodeNameCodeSequenceValues } from '../enums';
import formatContentItemValue from '../utils/formatContentItem';

const EMPTY_TAG_VALUE = '[empty]';

function OHIFCornerstoneSRContentItem(props) {
  const { contentItem, nodeIndexesTree, continuityOfContent } = props;
  const { ConceptNameCodeSequence } = contentItem;
  // Concept Name is type 1C, so some content items omit it (for example IMAGE items under CONTAINS).
  const { CodeValue, CodeMeaning } = ConceptNameCodeSequence ?? {};
  const isChildFirstNode = nodeIndexesTree[nodeIndexesTree.length - 1] === 0;
  const { servicesManager } = useSystem();
  const { displaySetService } = servicesManager.services;

  // A report can open before its referenced images arrive. Subscribe only for IMAGE
  // items and use the label as the snapshot so unrelated changes don't re-render them.
  const formattedValue = useSyncExternalStore(
    onChange => {
      if (contentItem.ValueType !== 'IMAGE') {
        return () => {};
      }

      const { EVENTS } = displaySetService;
      const added = displaySetService.subscribe(EVENTS.DISPLAY_SETS_ADDED, onChange);
      const changed = displaySetService.subscribe(EVENTS.DISPLAY_SETS_CHANGED, onChange);
      return () => {
        added.unsubscribe();
        changed.unsubscribe();
      };
    },
    () => formatContentItemValue(contentItem, displaySetService) ?? EMPTY_TAG_VALUE
  );
  const startWithAlphaNumCharRegEx = /^[a-zA-Z0-9]/;
  const isContinuous = continuityOfContent === 'CONTINUOUS';
  const isFinding = CodeValue === CodeNameCodeSequenceValues.Finding;
  const addExtraSpace =
    isContinuous && !isChildFirstNode && startWithAlphaNumCharRegEx.test(formattedValue?.[0]);

  // Collapse sequences of white space preserving newline characters
  let className = 'whitespace-pre-line';

  if (CodeValue === CodeNameCodeSequenceValues.Finding) {
    // Preserve spaces because it is common to see tabular text in a
    // "Findings" ConceptNameCodeSequence
    className = 'whitespace-pre-wrap';
  }

  if (isContinuous) {
    return (
      <>
        <span
          className={className}
          title={CodeMeaning}
        >
          {addExtraSpace ? ' ' : ''}
          {formattedValue}
        </span>
      </>
    );
  }

  return (
    <>
      <div className="mb-2">
        {CodeMeaning && <span className="font-bold">{CodeMeaning}: </span>}
        {isFinding ? (
          <pre>{formattedValue}</pre>
        ) : (
          <span className={className}>{formattedValue}</span>
        )}
      </div>
    </>
  );
}

export { OHIFCornerstoneSRContentItem };
