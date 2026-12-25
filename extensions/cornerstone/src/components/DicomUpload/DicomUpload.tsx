import { ReactElement, useEffect, useState } from 'react';
import Dropzone from 'react-dropzone';
import classNames from 'classnames';
import DicomFileUploader, { type UploadDataSource } from '../../utils/DicomFileUploader';
import DicomUploadProgress from './DicomUploadProgress';
import { Button } from '@ohif/ui-next';

declare module 'react' {
  interface InputHTMLAttributes<T> {
    /**
     * Makes a file input pick a folder and all the files in it. Chrome, Edge,
     * Firefox and Safari support it, but React's types do not list it. React
     * does not write a boolean to an attribute it does not know, so the value
     * is a string.
     */
    webkitdirectory?: string;
  }
}

type DicomUploadProps = {
  dataSource: UploadDataSource;
  onComplete: () => void;
  onStarted: () => void;
};

function DicomUpload({ dataSource, onComplete, onStarted }: DicomUploadProps): ReactElement {
  const baseClassNames =
    'min-h-[375px] flex flex-col bg-background select-none rounded-lg overflow-hidden';
  const [dicomFileUploaderArr, setDicomFileUploaderArr] = useState<DicomFileUploader[]>([]);

  // The uploads belong to this dialog. Once it closes, for example when a mode
  // change hides the modal, nobody can see or cancel them, so cancel the ones
  // still running. The list starts empty and only a drop replaces it, so the
  // extra run that strict mode gives a mounting component cancels nothing.
  useEffect(
    () => () => {
      dicomFileUploaderArr.forEach(dicomFileUploader => dicomFileUploader.cancel());
    },
    [dicomFileUploaderArr]
  );

  const onDrop = (acceptedFiles: File[]) => {
    onStarted();
    setDicomFileUploaderArr(acceptedFiles.map(file => new DicomFileUploader(file, dataSource)));
  };

  const getDropZoneComponent = (): ReactElement => {
    return (
      <Dropzone
        onDrop={onDrop}
        noClick
      >
        {({ getRootProps }) => (
          <div
            {...getRootProps()}
            className="m-5 flex h-full flex-col items-center justify-center rounded-2xl border"
            style={{ borderColor: 'hsl(var(--muted-foreground) / 0.25)' }}
          >
            <div className="flex gap-2">
              <Dropzone
                onDrop={onDrop}
                noDrag
              >
                {({ getRootProps, getInputProps }) => (
                  <div {...getRootProps()}>
                    <Button
                      variant="default"
                      size="lg"
                      disabled={false}
                      onClick={() => {}}
                    >
                      {'Add files'}
                      <input
                        {...getInputProps()}
                        data-cy="upload-files"
                        style={{ display: 'none' }}
                      />
                    </Button>
                  </div>
                )}
              </Dropzone>
              <Dropzone
                onDrop={onDrop}
                noDrag
              >
                {({ getRootProps, getInputProps }) => (
                  <div {...getRootProps()}>
                    <Button
                      variant="secondary"
                      size="lg"
                      disabled={false}
                      onClick={() => {}}
                    >
                      {'Add folder'}
                      <input
                        {...getInputProps()}
                        webkitdirectory="true"
                        style={{ display: 'none' }}
                      />
                    </Button>
                  </div>
                )}
              </Dropzone>
            </div>
            <div className="text-foreground pt-6 text-base">or drag images or folders here</div>
            <div className="text-muted-foreground pt-1 text-base">(DICOM files supported)</div>
          </div>
        )}
      </Dropzone>
    );
  };

  return (
    <>
      {dicomFileUploaderArr.length ? (
        <div className={classNames('h-[calc(100vh-300px)]', baseClassNames)}>
          <DicomUploadProgress
            dicomFileUploaderArr={dicomFileUploaderArr}
            onComplete={onComplete}
          />
        </div>
      ) : (
        <div className={classNames('h-[480px]', baseClassNames)}>{getDropZoneComponent()}</div>
      )}
    </>
  );
}



export default DicomUpload;
