import React, { ReactNode, useEffect, useState, useRef, type JSX } from 'react';
import classnames from 'classnames';
import ProgressDiscreteBar from './ProgressDiscreteBar';
import ProgressItemDetail from './ProgressItemDetail';
import ProgressItem from './ProgressItem';
import { Icons } from '../Icons';
import { ProgressDropdownOption } from './types';

const ProgressDropdown = ({
  options,
  value,
  children,
  dropDownWidth = '170',
  onChange,
}: {
  options: ProgressDropdownOption[];
  value?: string;
  children?: ReactNode;
  dropDownWidth?: string;
  onChange?: (change: { selectedOption: ProgressDropdownOption }) => void;
}): JSX.Element => {
  const element = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const toggleOpen = () => setOpen(s => !s);
  const [localValue, setLocalValue] = useState<string>();
  const selectedOptionIndex = options.findIndex(option => option.value === (value ?? localValue));
  const selectedOption = options[selectedOptionIndex];
  const nextOption = options[selectedOptionIndex + 1];
  const canMoveNext = Boolean(nextOption);

  function handleOptionSelected(option: ProgressDropdownOption) {
    setOpen(false);
    if (!option || selectedOption?.value === option.value) {
      return;
    }
    if (value === undefined) {
      setLocalValue(option.value);
    }
    option.onSelect?.();
    onChange?.({ selectedOption: option });
  }

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleDocumentClick = (event: MouseEvent) => {
      if (event.target instanceof Node && !element.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('click', handleDocumentClick);
    return () => document.removeEventListener('click', handleDocumentClick);
  }, [open]);

  return (
    <div
      ref={element}
      className="text-foreground relative grow select-none text-[0px]"
    >
      <div>
        <div className="mb-1.5 flex h-[26px]">
          <div
            className="bg-popover border-primary/40 flex grow cursor-pointer rounded border"
            style={{ width: `${dropDownWidth}px` }}
            onClick={toggleOpen}
          >
            <div className="flex grow">
              {selectedOption && <ProgressItemDetail option={selectedOption} />}

              {!selectedOption && <div className="ml-1 grow text-base leading-6">{children}</div>}
            </div>
            <Icons.ChevronDown className="text-primary mt-1.5 ml-1 mr-2" />
          </div>
          <button
            type="button"
            disabled={!canMoveNext}
            aria-label={nextOption?.label ?? 'Next step'}
            onClick={() => handleOptionSelected(nextOption)}
            className={classnames('ml-1.5 w-[26px] rounded text-base', {
              'bg-primary/60 hover:bg-primary/80': canMoveNext,
              'bg-popover pointer-events-none': !canMoveNext,
            })}
          >
            <Icons.ArrowRight
              className={classnames('text-foreground relative left-0.5 h-6 w-6', {
                'text-foreground': canMoveNext,
              })}
            />
          </button>
        </div>
        <div
          className={classnames(
            'absolute top-7 left-0 right-8 z-10 mt-0.5 origin-top',
            'bg-popover overflow-hidden transition-[max-height] duration-300',
            'border-input/50 rounded border shadow',
            'py-1',
            {
              hidden: !open,
              'max-h-[500px]': open,
            }
          )}
        >
          {options.map(option => (
            <ProgressItem
              key={option.value}
              option={option}
              onSelect={() => handleOptionSelected(option)}
            />
          ))}
        </div>

        <div>
          <ProgressDiscreteBar
            options={options.map(option =>
              option === selectedOption ? { ...option, activated: true } : option
            )}
          />
        </div>
      </div>
    </div>
  );
};

export default ProgressDropdown;
