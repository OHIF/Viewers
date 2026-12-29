import React, { useState } from 'react';
import { DicomMetadataStore, useSystem } from '@ohif/core';
import { useTranslation } from 'react-i18next';
import { Button, Input, Label, PanelSection } from '@ohif/ui-next';
import { useAssignedPet, usePetUnit } from './useAssignedPet';
import syncStartDateTime from '../utils/syncStartDateTime';

type InputRowProps = React.HTMLAttributes<HTMLDivElement>;
type InputRowLabelProps = {
  htmlFor: string;
  children?: React.ReactNode;
  unit?: string;
  className?: string;
};
type InputRowInputProps = React.ComponentProps<typeof Input>;

/** A label and an input on one row. */
function InputRow({ children, className, ...props }: InputRowProps) {
  return (
    <div
      className={`flex flex-row items-center space-x-4 ${className || ''}`}
      {...props}
    >
      {children}
    </div>
  );
}

function InputRowLabel({ children, unit, className, htmlFor }: InputRowLabelProps) {
  return (
    <Label
      htmlFor={htmlFor}
      className={`min-w-32 flex-shrink-0 ${className || ''}`}
    >
      {children}
      {unit && <span className="text-muted-foreground"> {unit}</span>}
    </Label>
  );
}

function InputRowInput({ className, ...props }: InputRowInputProps) {
  return (
    <Input
      className={`h-7 flex-1 ${className || ''}`}
      {...props}
    />
  );
}

InputRow.Label = InputRowLabel;
InputRow.Input = InputRowInput;

/** Keep draft patient data with this acquisition only. */
export default function PanelPetSUV() {
  const ptDisplaySet = useAssignedPet();
  return ptDisplaySet ? (
    <PetSUVForm
      key={ptDisplaySet.displaySetInstanceUID}
      ptDisplaySet={ptDisplaySet}
    />
  ) : null;
}

function PetSUVForm({ ptDisplaySet }: { ptDisplaySet: AppTypes.DisplaySet }) {
  const { commandsManager, servicesManager } = useSystem();
  const unit = usePetUnit(ptDisplaySet);
  const { t } = useTranslation('PanelSUV');
  const { displaySetService } = servicesManager.services;
  const [metadata, setMetadata] = useState(() =>
    commandsManager.runCommand('getPTMetadata', { ptDisplaySet })
  );
  if (!metadata) {
    return null;
  }
  const handleMetadataChange = changes => {
    setMetadata(previous => {
      const newState = { ...previous };
      Object.keys(changes).forEach(key => {
        if (typeof changes[key] === 'object') {
          newState[key] = {
            ...previous[key],
            ...changes[key],
          };
        } else {
          newState[key] = changes[key];
        }
      });
      return newState;
    });
  };

  function updateMetadata() {
    // metadata should be dcmjs naturalized
    DicomMetadataStore.updateMetadataForSeries(
      ptDisplaySet.StudyInstanceUID,
      ptDisplaySet.SeriesInstanceUID,
      metadata
    );

    // The factors changed for the whole series: also for the other display sets of it, which
    // may not show now.
    for (const displaySet of displaySetService.getDisplaySetsForSeries(
      ptDisplaySet.SeriesInstanceUID
    )) {
      if (displaySet.StudyInstanceUID === ptDisplaySet.StudyInstanceUID) {
        displaySetService.notifyDisplaySetUpdated(displaySet.displaySetInstanceUID, 'reload');
      }
    }

    // Crosshair position depends on the metadata values such as the positioning interaction
    // between series, so when the metadata is updated, the crosshairs need to be reset.
    setTimeout(() => {
      commandsManager.runCommand('resetCrosshairs');
    }, 0);
  }
  return (
    <>
      <div
        className="ohif-scrollbar flex min-h-0 flex-auto select-none flex-col justify-between overflow-auto"
        data-cy="petSUV-panel"
      >
        <div className="bg-background flex min-h-0 flex-1 flex-col text-base">
          <PanelSection defaultOpen={true}>
            <PanelSection.Header>{t('Patient Information')}</PanelSection.Header>
            <PanelSection.Content>
              <div className="bg-muted flex flex-col gap-3 p-2">
                {unit === 'native' && (
                  <p
                    role="status"
                    data-cy="pet-native-units"
                    className="text-muted-foreground text-sm"
                  >
                    {t('SUV unavailable. PET values are in the original units.')}
                  </p>
                )}
                {unit === 'mixed' && (
                  <p
                    role="status"
                    data-cy="pet-mixed-units"
                    className="text-muted-foreground text-sm"
                  >
                    {t(
                      'Some PET images are on another SUV scale. Reload the data to use one scale.'
                    )}
                  </p>
                )}
                <InputRow>
                  <InputRow.Label htmlFor="pet-sex-input">{t('Patient Sex')}</InputRow.Label>
                  <InputRow.Input
                    id="pet-sex-input"
                    data-cy="pet-sex-input"
                    value={metadata.PatientSex || ''}
                    onChange={e => {
                      handleMetadataChange({
                        PatientSex: e.target.value,
                      });
                    }}
                  />
                </InputRow>

                <InputRow>
                  <InputRow.Label
                    htmlFor="weight-input"
                    unit="kg"
                  >
                    {t('Weight')}
                  </InputRow.Label>
                  <InputRow.Input
                    id="weight-input"
                    data-cy="weight-input"
                    value={metadata.PatientWeight || ''}
                    onChange={e => {
                      handleMetadataChange({
                        PatientWeight: e.target.value,
                      });
                    }}
                  />
                </InputRow>

                <InputRow>
                  <InputRow.Label
                    htmlFor="pet-total-dose-input"
                    unit="bq"
                  >
                    {t('Total Dose')}
                  </InputRow.Label>
                  <InputRow.Input
                    id="pet-total-dose-input"
                    data-cy="pet-total-dose-input"
                    value={
                      metadata.RadiopharmaceuticalInformationSequence.RadionuclideTotalDose || ''
                    }
                    onChange={e => {
                      handleMetadataChange({
                        RadiopharmaceuticalInformationSequence: {
                          RadionuclideTotalDose: e.target.value,
                        },
                      });
                    }}
                  />
                </InputRow>

                <InputRow>
                  <InputRow.Label
                    htmlFor="pet-half-life-input"
                    unit="s"
                  >
                    {t('Half Life')}
                  </InputRow.Label>
                  <InputRow.Input
                    id="pet-half-life-input"
                    data-cy="pet-half-life-input"
                    value={
                      metadata.RadiopharmaceuticalInformationSequence.RadionuclideHalfLife || ''
                    }
                    onChange={e => {
                      handleMetadataChange({
                        RadiopharmaceuticalInformationSequence: {
                          RadionuclideHalfLife: e.target.value,
                        },
                      });
                    }}
                  />
                </InputRow>

                <InputRow>
                  <InputRow.Label htmlFor="pet-injection-time-input">
                    {t('Injection Time')}
                  </InputRow.Label>
                  <InputRow.Input
                    id="pet-injection-time-input"
                    data-cy="pet-injection-time-input"
                    value={
                      metadata.RadiopharmaceuticalInformationSequence
                        .RadiopharmaceuticalStartTime || ''
                    }
                    onChange={e => {
                      handleMetadataChange({
                        RadiopharmaceuticalInformationSequence: {
                          RadiopharmaceuticalStartTime: e.target.value,
                          RadiopharmaceuticalStartDateTime: syncStartDateTime(
                            metadata.RadiopharmaceuticalInformationSequence
                              .RadiopharmaceuticalStartDateTime,
                            e.target.value
                          ),
                        },
                      });
                    }}
                  />
                </InputRow>

                <InputRow>
                  <InputRow.Label htmlFor="pet-series-time">{t('Series Time')}</InputRow.Label>
                  <InputRow.Input
                    id="pet-series-time"
                    data-cy="pet-series-time"
                    value={metadata.SeriesTime || ''}
                    readOnly
                  />
                </InputRow>

                <Button
                  variant="default"
                  size="sm"
                  className="self-end px-4"
                  dataCY="pet-reload-data"
                  onClick={updateMetadata}
                >
                  {t('Reload Data')}
                </Button>
              </div>
            </PanelSection.Content>
          </PanelSection>
        </div>
      </div>
    </>
  );
}
